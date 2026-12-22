import { t, useLanguage } from './i18n.js';
import { emptyConfig, normalize, proxyConfig, activeMode, addHosts, domain, TEMP_PREFIX } from './model.js';
import { grants, siteHost } from './diagnostics.js';
import { configure, updatePreferences, installMonitor, pendingSubmission, snapshot, setElements, recordElement } from './monitor.js';

const settings = chrome.proxy.settings;
const storage = chrome.storage.local;
const session = chrome.storage.session;
const scope = 'regular_only';
const ownPages = ['popup.html', 'options.html'].map(path => chrome.runtime.getURL(path));

function call(method, details) {
  return new Promise((resolve, reject) => {
    settings[method](details, value => {
      const error = chrome.runtime.lastError;
      if (error) reject(new Error(error.message));
      else resolve(value);
    });
  });
}
const inspect = () => call('get',{incognito:false});
function read(cfg, temps, setting) {
  const level = setting.levelOfControl;
  const blocked = level === 'not_controllable' ? t('policy')
    : level === 'controlled_by_other_extensions' ? t('otherExtension') : '';
  return {active:activeMode(cfg,setting,temps), blocked};
}
async function apply(cfg, mode, temps = []) {
  const value = proxyConfig(cfg, mode, temps);
  if (value) await call('set', {scope, value});
  else await call('clear', {scope});
  const result = read(cfg, temps, await inspect());
  if (result.active !== mode) throw new Error(result.blocked || t('notApplied'));
  return result;
}
async function load() {
  const [{config},{temporary = [],undo},setting] = await Promise.all([
    storage.get('config'),session.get(['temporary','undo']),inspect()
  ]);
  const cfg = config ? normalize(config.data) : emptyConfig();
  const revision = config?.revision ?? '';
  const valid = temporary.filter(t=>cfg.profiles.some(p=>p.id===t.target));
  const state = read(cfg,valid,setting);
  const temps = valid.filter(t=>t.until > Date.now());
  // Chrome persists the PAC independently of extension storage. Only replace
  // our own marked script after session loss. The PAC itself enforces expiry.
  const ours = setting.levelOfControl === 'controlled_by_this_extension';
  if (ours && setting.value.pacScript?.data?.startsWith(TEMP_PREFIX) &&
      (state.active === 'unknown' || temps.length !== temporary.length)) {
    Object.assign(state, await apply(cfg,'auto',temps));
  }
  if (temps.length !== temporary.length) await session.set({temporary:temps});
  return {cfg,revision,temps,...state,canUndo:Boolean(undo && undo.revision === revision)};
}

async function commit(old,cfg,mode,temps,record,undo) {
  const prior = old.active === 'unknown' ? null : proxyConfig(old.cfg,old.active,old.temps);
  const next = proxyConfig(cfg,mode,temps);
  const changed = old.active === 'unknown' || JSON.stringify(prior) !== JSON.stringify(next);
  const previous = await session.get('undo');
  try {
    if (changed) await apply(cfg,mode,temps);
    await session.set({temporary:temps,undo});
    if (record) await storage.set({config:record});
  } catch (error) {
    try {
      await session.set({temporary:old.temps,undo:previous.undo ?? null});
      if (changed) {
        const actual = read(old.cfg,old.temps,await inspect());
        if (actual.blocked || old.active === 'unknown') await apply(old.cfg,'off');
        else if (actual.active !== old.active) await apply(old.cfg,old.active,old.temps);
      }
    } catch { throw new Error(t('recovery')); }
    throw error;
  }
}
async function refreshPage(msg, old, result) {
  const requested = msg.reload === true;
  const switching = (msg.type === 'switch' || msg.type === 'prefer') &&
    result.active !== old.active && !['off','unknown'].includes(result.active);
  if (!requested && !switching) return;
  if (!Number.isInteger(msg.tabId) || msg.tabId < 0 || !siteHost(msg.pageUrl)) {
    if (requested) result.warning = t('manualReload');
    return;
  }
  try {
    const tab = await chrome.tabs.get(msg.tabId);
    const destination = tab.pendingUrl || tab.url;
    if (!tab.active || destination !== msg.pageUrl) {
      if (requested) result.warning = t('pageChanged');
      return;
    }
    if (!requested && tab.status !== 'loading' && !tab.pendingUrl) return;
    if (pendingSubmission(msg.tabId)) {
      result.warning = t('submission');
      return;
    }
    if (tab.pendingUrl && tab.pendingUrl !== tab.url) {
      // reload() targets the last committed document, which can be a different
      // site. Restart only the pending HTTP(S) navigation read back from Chrome.
      const url = new URL(tab.pendingUrl);
      if (url.username || url.password) throw new Error();
      await chrome.tabs.update(msg.tabId,{url:tab.pendingUrl});
    } else {
      await chrome.tabs.reload(msg.tabId,{bypassCache:true});
    }
  } catch {
    result.warning = t('reloadFailed');
  }
}

async function handle(msg) {
  useLanguage(msg.uiLanguage ?? 'zh');
  if (msg.type === 'diagnostics') return snapshot(msg.tabId);
  if (msg.type === 'elements') return {enabled:await setElements(msg.enabled === true)};
  if (msg.type === 'monitor') return {enabled:await configure(msg.enabled === true)};
  if (msg.type === 'release') {
    await apply(emptyConfig(),'off');
    await session.remove(['temporary','undo']);
    if (msg.erase === true) {
      await configure(false);
      if (await chrome.permissions.contains({permissions:['scripting']})) {
        await chrome.permissions.remove({permissions:['scripting']});
      }
      await storage.remove(['config','language']);
      if (await chrome.permissions.contains(grants)) await chrome.permissions.remove(grants);
    }
    const released = await load();
    await updatePreferences(released.cfg, released.temps);
    return released;
  }
  const old = await load();
  if (msg.type === 'read') return old;
  if (msg.revision !== old.revision) throw new Error(t('staleConfig'));
  if (old.blocked) throw new Error(old.blocked);
  let {cfg,active:mode,temps} = old;
  let undo = null;
  let persist = true;
  if (mode === 'unknown' && msg.type !== 'switch') throw new Error(t('reselect'));
  switch (msg.type) {
    case 'switch':
      mode = msg.mode;
      persist = false;
      break;
    case 'save':
      cfg = normalize(msg.data);
      temps = temps.filter(t=>cfg.profiles.some(p=>p.id===t.target));
      break;
    case 'prefer':
      cfg = normalize({...cfg,preferred:msg.target});
      if (mode !== 'direct' && mode !== 'auto' && mode !== 'off') mode = cfg.preferred;
      break;
    case 'ignore':
      cfg = normalize({...cfg,ignored:[...cfg.ignored,domain(msg.host)]});
      break;
    case 'quick': {
      const hosts = [...new Set(msg.hosts.map(domain))];
      const hasProfile = cfg.profiles.some(p=>p.id===msg.target);
      if (!hosts.length || (!hasProfile && (msg.temporary || msg.target !== 'direct'))) throw new Error(t('addFirst'));
      temps = temps.filter(t=>!hosts.includes(t.host));
      if (msg.temporary) {
        const minutes = msg.minutes === undefined ? 30 : msg.minutes;
        if (![5,30,60].includes(minutes)) throw new Error(t('invalidTempDuration'));
        const until = Date.now()+minutes*60*1000;
        temps = [...hosts.map(host=>({host,kind:'suffix',target:msg.target,until})),...temps];
        if (temps.length>100) throw new Error(t('tempLimit'));
        persist = false;
      } else {
        cfg = addHosts(cfg,hosts,msg.target,msg.kind);
      }
      mode = 'auto';
      undo = {rules:old.cfg.rules,temps:old.temps,mode:old.active,persist};
      break;
    }
    case 'promoteTemp': {
      const host = domain(msg.host);
      const selected = temps.find(entry=>entry.host===host);
      if (!selected) throw new Error(t('noTemporary'));
      cfg = addHosts(cfg,[host],selected.target,selected.kind ?? 'suffix');
      temps = temps.filter(entry=>entry.host!==host);
      mode = 'auto';
      undo = {rules:old.cfg.rules,temps:old.temps,mode:old.active,persist:true};
      break;
    }
    case 'cancelTemp':
      temps = temps.filter(t=>t.host!==msg.host);
      persist = false;
      break;
    case 'undo': {
      const saved = (await session.get('undo')).undo;
      if (!old.canUndo || !saved) throw new Error(t('noUndo'));
      cfg = normalize({...cfg,rules:saved.rules});
      temps = saved.temps.filter(t=>t.until>Date.now());
      mode = saved.mode;
      persist = saved.persist;
      break;
    }
    default: throw new Error(t('invalidAction'));
  }
  const record = persist ? {revision:crypto.randomUUID(),data:cfg} : null;
  if (undo) undo.revision = record?.revision ?? old.revision;
  await commit(old,cfg,mode,temps,record,undo);
  // Refresh all badges only after the proxy and storage transaction succeeds.
  if (['save','quick','promoteTemp','ignore','undo','cancelTemp'].includes(msg.type)) {
    await updatePreferences(cfg,temps);
  }
  const result = await load();
  await refreshPage(msg,old,result);
  return result;
}

if (chrome.permissions) installMonitor();
let queue = load().catch(()=>{});
chrome.runtime.onStartup?.addListener(()=>{ queue = queue.then(load).catch(()=>{}); });
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (message?.type==='elementFailure') {
    recordElement(message,sender);
    return false;
  }
  if (!ownPages.includes(sender.url)) return false;
  queue = queue.then(()=>handle(message)).then(
    data=>reply({data}),error=>reply({error:error.message})
  ).catch(()=>{}); // The popup may have closed.
  return true;
});
