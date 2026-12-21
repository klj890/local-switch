import {grants, aggregate, failureOf} from './diagnostics.js';

const prefix = 'failures:';
const pending = new Map();
let enabled = false;
let listening = false;
let epoch = 0;
let queue = Promise.resolve();
const filter = {urls:grants.origins};
const session = chrome.storage.session;
const local = chrome.storage.local;
function serial(task) {
  const result = queue.then(task);
  queue = result.catch(()=>{});
  return result;
}
async function badge(tabId, count) {
  const action = chrome.action;
  try {
    if (count) await action.setBadgeBackgroundColor({tabId,color:'#bd352e'});
    await action.setBadgeText({tabId,text:count ? String(count) : ''});
  } catch { /* Chrome already removed the tab. */ }
}
async function write(tabId, rows) {
  const key = prefix+tabId;
  if (rows.length) await session.set({[key]:rows});
  else await session.remove(key);
  await badge(tabId,rows.length);
}
async function clearAll() {
  const keys = Object.keys(await session.get(null)).filter(k=>k.startsWith(prefix));
  await session.remove(keys);
  await Promise.all(keys.map(k=>badge(Number(k.slice(prefix.length)),0)));
}
function reset(tabId) {
  if (tabId < 0) return;
  for (const [id,request] of pending) if (request.tabId === tabId) pending.delete(id);
  serial(async()=>{ if (enabled) await write(tabId,[]); });
}
// An in-flight form submission cannot be faithfully restarted by URL alone.
export function pendingSubmission(tabId) {
  for (const item of pending.values()) {
    if (item.tabId === tabId && item.submission) return true;
  }
  return false;
}
function start({type,requestId,tabId,method}) {
  if (tabId < 0) return;
  if (type === 'main_frame') reset(tabId);
  if (pending.size >= 4096) pending.delete(pending.keys().next().value);
  pending.set(requestId,{tabId,submission:type === 'main_frame' && method !== 'GET'});
}
function done({requestId}) { pending.delete(requestId); }
function error(details) {
  const {requestId,tabId} = details;
  if (pending.get(requestId)?.tabId !== tabId) return;
  pending.delete(requestId);
  const failure = failureOf(details);
  if (!failure) return;
  const generation = epoch;
  serial(async()=>{
    if (!enabled || generation !== epoch) return;
    const key = prefix+tabId;
    const [{config}, record] = await Promise.all([local.get('config'),session.get(key)]);
    if (config?.data?.ignored?.includes(failure.host) || !enabled || generation !== epoch) return;
    await write(tabId,aggregate(record[key] ?? [],failure));
  });
}
function attach() {
  if (listening || !chrome.webRequest?.onBeforeRequest) return;
  const api = chrome.webRequest;
  api.onBeforeRequest.addListener(start, filter);
  api.onCompleted.addListener(done, filter);
  api.onErrorOccurred.addListener(error, filter);
  listening = true;
}
function detach() {
  if (listening && chrome.webRequest) {
    const api = chrome.webRequest;
    api.onBeforeRequest.removeListener(start);
    api.onCompleted.removeListener(done);
    api.onErrorOccurred.removeListener(error);
  }
  listening = false;
  pending.clear();
}
export function configure(want) {
  if (want === false) {
    enabled = false;
    epoch++;
    detach();
  }
  return serial(async()=>{
    const allowed = await chrome.permissions.contains(grants);
    const previous = (await local.get('monitoring')).monitoring === true;
    enabled = allowed && (want ?? previous);
    if (enabled) {
      attach();
      if (!listening) throw new Error('浏览器尚未提供监控权限，请重试。');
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
    const key = prefix+tabId;
    const rows = enabled && tabId >= 0 ? (await session.get(key))[key] ?? [] : [];
    return {enabled,rows};
  });
}
export function forgetIgnored(ignored) {
  return serial(async()=>{
    if (!enabled || !ignored.length) return;
    for (const [key,rows] of Object.entries(await session.get(null))) {
      if (!key.startsWith(prefix)) continue;
      const rest = rows.filter(r=>!ignored.includes(r.host));
      if (rest.length !== rows.length) await write(Number(key.slice(prefix.length)),rest);
    }
  });
}
export function installMonitor() {
  // Register synchronously on worker wake. No records are written until permission
  // and the user's preference have both been checked by the first queued task.
  attach();
  configure();
  chrome.permissions.onRemoved.addListener(removed=>{
    const relevant = removed.permissions?.includes('webRequest') || removed.origins?.some(origin=>grants.origins.includes(origin));
    configure(relevant ? false : undefined);
  });
  chrome.permissions.onAdded.addListener(()=>configure());
  chrome.tabs.onRemoved.addListener(reset);
  chrome.tabs.onUpdated.addListener((id,change)=>{
    // Navigating out of the HTTP(S) filter cannot trigger onBeforeRequest.
    if (change.url && !/^https?:/i.test(change.url) && !change.url.startsWith('chrome-error:')) reset(id);
  });
  chrome.tabs.onReplaced.addListener((added,removed)=>{reset(removed);reset(added);});
}
