import { elementGrant, elementInfo, enableElements } from './elements.js';
import { t } from './i18n.js';
import {grants, aggregate, failureOf, responseFailure, requestInfo, combineRows} from './diagnostics.js';
import {DEFAULT_TIMEOUT, matchRule, matchesHost, normalize} from './model.js';

const prefix = 'failures:';
const slowPrefix = 'slow:';
const pending = new Map();
let enabled = false;
let elements = false;
let listening = false;
let timeoutSeconds = DEFAULT_TIMEOUT;
let ignored = new Set();
let rules = [];
let temporary = [];

// A fallback destination has no explicit rule. Keep suggesting those hosts.
function covered(host) {
  return ignored.has(host) ||
    temporary.some(entry=>entry.until>Date.now() && matchesHost(entry,host)) ||
    matchRule({rules},host) !== -1;
}
let timer;
let queue = Promise.resolve();
const writes = new Map();
const filter = {urls:grants.origins};
const session = chrome.storage.session;
const local = chrome.storage.local;
function serial(task) {
  const result = queue.then(task);
  queue = result.then(()=>{},()=>{});
  return result;
}
async function badge(tabId, count) {
  try {
    if (count) await chrome.action.setBadgeBackgroundColor({tabId,color:'#bd352e'});
    await chrome.action.setBadgeText({tabId,text:count ? String(count) : ''});
  } catch { /* Chrome already removed the tab. */ }
}
async function failuresFor(tabId) {
  const queued = writes.get(tabId);
  if (queued) return queued.rows;
  const key = prefix+tabId;
  return (await session.get(key))[key] ?? [];
}
function overdue(tabId) {
  const slow = [];
  const counts = new Map();
  for (const item of pending.values()) {
    if (item.tabId!==tabId || !item.slow) continue;
    const host = item.info.host;
    const count = counts.get(host) ?? 0;
    if ((!count && counts.size >= 32) || count >= 5) continue;
    counts.set(host,count+1);
    slow.push(item);
  }
  return slow;
}
async function writeNow(tabId, rows) {
  const slow = overdue(tabId);
  const set = {}, remove = [];
  for (const [key,value] of [[prefix+tabId,rows],[slowPrefix+tabId,slow]]) {
    if (value.length) set[key] = value;
    else remove.push(key);
  }
  if (Object.keys(set).length) await session.set(set);
  if (remove.length) await session.remove(remove);
  await badge(tabId,combineRows(rows,slow).length);
}
function publish(tabId, rows) {
  if (!enabled) return;
  const previous = writes.get(tabId);
  if (previous) clearTimeout(previous.timer);
  const entry = {rows,timer:undefined};
  entry.timer = setTimeout(()=>{ serial(()=>flush(tabId)); },40);
  writes.set(tabId,entry);
}
async function flush(tabId) {
  const entry = writes.get(tabId);
  if (!entry) return;
  clearTimeout(entry.timer);
  writes.delete(tabId);
  await writeNow(tabId,entry.rows);
}
async function flushAll() {
  for (const tabId of [...writes.keys()]) await flush(tabId);
}
function diagnosticKeys(record) {
  return Object.keys(record).filter(k=>k.startsWith(prefix)||k.startsWith(slowPrefix));
}
function cancelWrites() {
  const tabs = new Set(writes.keys());
  for (const entry of writes.values()) clearTimeout(entry.timer);
  writes.clear();
  return tabs;
}
async function clearAll(extraTabs = []) {
  const pendingTabs = cancelWrites();
  const keys = diagnosticKeys(await session.get(null));
  await session.remove(keys);
  const tabs = new Set([...extraTabs,...pendingTabs,...keys.map(k=>Number(k.split(':')[1]))]);
  for (const id of tabs) await badge(id,0);
}
async function reset(tabId) {
  if (tabId < 0) return;
  for (const [id,request] of pending) if (request.tabId === tabId) pending.delete(id);
  if (enabled) {
    publish(tabId,[]);
    await flush(tabId);
  }
}
export function pendingSubmission(tabId) {
  for (const item of pending.values()) {
    if (item.tabId === tabId && item.submission) return true;
  }
  return false;
}

// One deadline for all tabs. The maximum delay stays below MV3's idle timeout.
// Once surfaced, keep the redacted entries in session memory across worker sleeps.
function schedule(delay) {
  if (!timer && enabled && timeoutSeconds) {
    timer = setTimeout(()=>{ timer=undefined; serial(()=>checkDeadlines()); },Math.max(0,delay));
  }
}
async function checkDeadlines(changed = new Set()) {
  if (!enabled) return;
  const now = Date.now();
  let next = Infinity;
  for (const item of pending.values()) {
    const eligible = item.info && timeoutSeconds && !ignored.has(item.info.host);
    const remaining = item.since + timeoutSeconds*1000 - now;
    const slow = Boolean(eligible && remaining <= 0 && !covered(item.info.host));
    if (item.slow !== slow) {
      item.slow = slow;
      changed.add(item.tabId);
    }
    if (eligible && !slow) next = Math.min(next,remaining);
  }
  if (Number.isFinite(next)) schedule(next);
  for (const tabId of changed) {
    const rows = (await failuresFor(tabId)).filter(row=>!covered(row.host));
    await publish(tabId,rows);
  }
}
function start({type,requestId,tabId,method,url}) {
  if (tabId < 0) return;
  const since = Date.now();
  const info = requestInfo(url,type);
  serial(async()=>{
    if (!enabled) return;
    if (type === 'main_frame') await reset(tabId);
    if (pending.size >= 4096) await finish(pending.keys().next().value);
    if (pending.has(requestId)) await finish(requestId);
    pending.set(requestId,{requestId,tabId,since,info,slow:false,submission:type==='main_frame' && method!=='GET'});
    if (info && !ignored.has(info.host)) schedule(since+timeoutSeconds*1000-Date.now());
  });
}
function headers(details) {
  const {requestId} = details;
  const httpError = responseFailure(details);
  serial(async()=>{
    const item = pending.get(requestId);
    if (!item) return;
    item.info = null;
    item.httpError = httpError;
    if (item.slow) {
      item.slow = false;
      await publish(item.tabId,await failuresFor(item.tabId));
    }
  });
}
async function changeElements(want, flushDiagnostics = true) {
  if (flushDiagnostics) await flushAll();
  elements = await enableElements(want);
  if (!elements && enabled) {
    for (const [key,rows] of Object.entries(await session.get(null))) {
      if (!key.startsWith(prefix)) continue;
      const kept = [];
      for (const row of rows) {
        const items = row.items.filter(i=>i.code !== 'elementError');
        if (items.length) kept.push({...row,items,count:row.count-(row.items.length-items.length)});
      }
      await publish(Number(key.slice(prefix.length)),kept);
    }
  }
  if (flushDiagnostics) await flushAll();
  return elements;
}
export function setElements(want) {
  return serial(async()=>{
    if (want && !enabled) return false;
    return changeElements(want);
  });
}

export function recordElement(message,sender) {
  const item=elementInfo(message,sender);
  if (!item) return;
  const tabId=sender.tab.id;
  serial(async()=>{
    if (!enabled || !elements || covered(item.host)) return;
    const rows=await failuresFor(tabId);
    if (rows.some(row=>row.items.some(i=>i.url===item.url && i.resourceType===item.resourceType))) return;
    const active=await chrome.tabs.sendMessage(tabId,{type:'elementDocument'},
      {documentId:sender.documentId}).catch(()=>false);
    if (active && enabled && elements) await publish(tabId,aggregate(rows,item));
  });
}

async function finish(requestId,failure) {
  const item = pending.get(requestId);
  if (!item) return;
  pending.delete(requestId);
  failure = item.httpError ?? failure;
  const record = failure && !covered(failure.host);
  if (!enabled || (!item.slow && !record)) return;
  const rows = await failuresFor(item.tabId);
  await publish(item.tabId,record ? aggregate(rows,failure) : rows);
}
function done(details) {
  const {requestId,tabId} = details;
  const failure = responseFailure(details);
  serial(()=>{
    if (pending.get(requestId)?.tabId === tabId) return finish(requestId,failure);
  });
}
function error(details) {
  const {requestId,tabId} = details;
  const failure = failureOf(details);
  serial(()=>{
    if (pending.get(requestId)?.tabId===tabId) return finish(requestId,failure);
  });
}
function attach() {
  if (listening || !chrome.webRequest?.onBeforeRequest) return;
  const api = chrome.webRequest;
  api.onBeforeRequest.addListener(start, filter);
  api.onHeadersReceived.addListener(headers, filter);
  api.onCompleted.addListener(done, filter);
  api.onErrorOccurred.addListener(error, filter);
  listening = true;
}
function detach() {
  if (listening && chrome.webRequest) {
    const api = chrome.webRequest;
    api.onBeforeRequest.removeListener(start);
    api.onHeadersReceived.removeListener(headers);
    api.onCompleted.removeListener(done);
    api.onErrorOccurred.removeListener(error);
  }
  listening = false;
  clearTimeout(timer);
  timer = undefined;
  pending.clear();
}
function preferences(cfg, temps = []) {
  rules = cfg?.rules ?? [];
  temporary = temps;
  timeoutSeconds = cfg?.timeoutSeconds ?? DEFAULT_TIMEOUT;
  ignored = new Set(cfg?.ignored ?? []);
}
export function configure(want) {
  const closingTabs = want === false ? cancelWrites() : new Set();
  if (want === false) {
    enabled = false;
    detach();
  }
  return serial(async()=>{
    let previous = false;
    try {
      const allowed = await chrome.permissions.contains(grants);
      previous = (await local.get('monitoring')).monitoring === true;
      const resume = !enabled && previous;
      enabled = allowed && (want ?? previous);
      const previousElements = (await local.get('elements')).elements === true;
      const canInspect = previousElements && enabled && await chrome.permissions.contains(elementGrant);
      if (previousElements || elements) await changeElements(Boolean(canInspect),want !== false);
      if (enabled) {
        attach();
        if (!listening) throw new Error(t('noAccess'));
        const saved = (await local.get('config')).config?.data;
        const state = await session.get(resume ? null : 'temporary');
        preferences(saved?.rules ? normalize(saved) : saved, state.temporary);
        if (resume) {
          for (const [key,items] of Object.entries(state)) {
            if (key.startsWith(slowPrefix)) for (const item of items) pending.set(item.requestId,item);
          }
          await checkDeadlines(new Set(diagnosticKeys(state).map(key=>Number(key.split(':')[1]))));
        }
        if (!previous) await local.set({monitoring:true});
      } else {
        detach();
        if (want !== false) {
          if (previous) await local.remove('monitoring');
          await clearAll();
        }
      }
      return enabled;
    } finally {
      if (want === false) {
        detach();
        try {
          if (previous) await local.remove('monitoring');
        } finally {
          await clearAll(closingTabs);
        }
      }
    }
  });
}
export function snapshot(tabId) {
  return serial(async()=>{
    await flush(tabId);
    const rows = enabled && tabId >= 0 ? combineRows(await failuresFor(tabId),overdue(tabId)) : [];
    return {enabled,rows,timeoutSeconds,elements};
  });
}
export function updatePreferences(cfg, temps = []) {
  return serial(async()=>{
    const affected = new Set(writes.keys());
    await flushAll();
    preferences(cfg, temps);
    if (!enabled) return;
    clearTimeout(timer);
    timer = undefined;
    const tabs = new Set(diagnosticKeys(await session.get(null)).map(key=>Number(key.split(':')[1])));
    for (const tabId of affected) tabs.add(tabId);
    await checkDeadlines(tabs);
    await flushAll();
  });
}
export function installMonitor() {
  attach();
  configure();
  chrome.permissions.onRemoved.addListener(removed=>{
    const relevant = removed.permissions?.includes('webRequest') || removed.origins?.some(origin=>grants.origins.includes(origin));
    configure(relevant ? false : undefined);
  });
  chrome.permissions.onAdded.addListener(()=>configure());
  chrome.tabs.onRemoved.addListener(id=>serial(()=>reset(id)));
  chrome.tabs.onReplaced.addListener((added,removed)=>serial(async()=>{await reset(removed);await reset(added);}));
  chrome.tabs.onUpdated.addListener((id,change)=>{
    if (change.url && !/^https?:/i.test(change.url) && !change.url.startsWith('chrome-error:')) serial(()=>reset(id));
  });
}
