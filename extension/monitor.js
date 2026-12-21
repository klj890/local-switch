import { t } from './i18n.js';
import {grants, aggregate, failureOf, requestInfo, combineRows} from './diagnostics.js';
import {DEFAULT_TIMEOUT} from './model.js';

const prefix = 'failures:';
const slowPrefix = 'slow:';
const pending = new Map();
let enabled = false;
let listening = false;
let timeoutSeconds = DEFAULT_TIMEOUT;
let ignored = new Set();
let timer;
let queue = Promise.resolve();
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
async function publish(tabId, rows) {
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
function diagnosticKeys(record) {
  return Object.keys(record).filter(k=>k.startsWith(prefix)||k.startsWith(slowPrefix));
}
async function clearAll() {
  const keys = diagnosticKeys(await session.get(null));
  await session.remove(keys);
  const tabs = new Set(keys.map(k=>Number(k.split(':')[1])));
  for (const id of tabs) await badge(id,0);
}
async function reset(tabId) {
  if (tabId < 0) return;
  for (const [id,request] of pending) if (request.tabId === tabId) pending.delete(id);
  if (enabled) await publish(tabId,[]);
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
    const slow = Boolean(eligible && remaining <= 0);
    if (item.slow !== slow) {
      item.slow = slow;
      changed.add(item.tabId);
    }
    if (eligible && !slow) next = Math.min(next,remaining);
  }
  if (Number.isFinite(next)) schedule(next);
  for (const tabId of changed) {
    const rows = (await failuresFor(tabId)).filter(row=>!ignored.has(row.host));
    await publish(tabId,rows);
  }
}
function start({type,requestId,tabId,method,url}) {
  if (tabId < 0) return;
  const since = Date.now();
  const info = requestInfo(url);
  serial(async()=>{
    if (!enabled) return;
    if (type === 'main_frame') await reset(tabId);
    if (pending.size >= 4096) await finish(pending.keys().next().value);
    if (pending.has(requestId)) await finish(requestId);
    pending.set(requestId,{requestId,tabId,since,info,slow:false,submission:type==='main_frame' && method!=='GET'});
    if (info && !ignored.has(info.host)) schedule(since+timeoutSeconds*1000-Date.now());
  });
}
function headers({requestId}) {
  serial(async()=>{
    const item = pending.get(requestId);
    if (!item) return;
    item.info = null;
    if (item.slow) {
      item.slow = false;
      await publish(item.tabId,await failuresFor(item.tabId));
    }
  });
}
async function finish(requestId,failure) {
  const item = pending.get(requestId);
  if (!item) return;
  pending.delete(requestId);
  const record = failure && !ignored.has(failure.host);
  if (!enabled || (!item.slow && !record)) return;
  const rows = await failuresFor(item.tabId);
  await publish(item.tabId,record ? aggregate(rows,failure) : rows);
}
function done({requestId}) { serial(()=>finish(requestId)); }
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
function preferences(cfg) {
  timeoutSeconds = cfg?.timeoutSeconds ?? DEFAULT_TIMEOUT;
  ignored = new Set(cfg?.ignored ?? []);
}
export function configure(want) {
  if (want === false) {
    enabled = false;
    detach();
  }
  return serial(async()=>{
    const allowed = await chrome.permissions.contains(grants);
    const previous = (await local.get('monitoring')).monitoring === true;
    const resume = !enabled && previous;
    enabled = allowed && (want ?? previous);
    if (enabled) {
      attach();
      if (!listening) throw new Error(t('noAccess'));
      preferences((await local.get('config')).config?.data);
      if (resume) {
        for (const [key,items] of Object.entries(await session.get(null))) {
          if (key.startsWith(slowPrefix)) for (const item of items) pending.set(item.requestId,item);
        }
        await checkDeadlines();
      }
      if (!previous) await local.set({monitoring:true});
    } else {
      detach();
      if (previous) await local.remove('monitoring');
      await clearAll();
    }
    return enabled;
  });
}
export function snapshot(tabId) {
  return serial(async()=>{
    const rows = enabled && tabId >= 0 ? combineRows(await failuresFor(tabId),overdue(tabId)) : [];
    return {enabled,rows,timeoutSeconds};
  });
}
export function updatePreferences(cfg) {
  return serial(async()=>{
    preferences(cfg);
    if (!enabled) return;
    clearTimeout(timer);
    timer = undefined;
    const tabs = new Set(diagnosticKeys(await session.get(null)).map(key=>Number(key.split(':')[1])));
    await checkDeadlines(tabs);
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
