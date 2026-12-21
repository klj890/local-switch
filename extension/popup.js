import { t, initLanguage } from './i18n.js';
import { messages } from './popup-messages.js';
import { $, element, request, observe, status } from './common.js';
import { description, matchRule, matchesHost, targetName } from './model.js';
import { suggestHosts } from './domain.js';
import { grants, siteHost } from './diagnostics.js';

await initLanguage(messages);

let renderId = 0;
let state, tab, busy = false, pending = false;
const pageUrl = () => tab?.pendingUrl || tab?.url;
const host = () => siteHost(pageUrl());
// Snapshot the displayed destination. Only the worker uses it for a transient
// equality check, never to choose a new navigation target.
const pageRef = () => ({tabId:tab?.id,pageUrl:pageUrl()});
const target = () => $('proxy').value;
const disabled = () => !target() || Boolean(state.blocked);
const checked = () => [...$('failures').querySelectorAll('input:checked')].map(el=>el.value);
function addProxy(hosts,temporary=false) {
  if (!hosts.length || disabled()) return;
  // Capture the user's selection. Live diagnostic updates must not change
  // the hosts or target between opening the dialog and confirming.
  const draft = {
    hosts,temporary,target:target(),reload:true,...pageRef(),revision:state.revision
  };
  if (temporary) return update('quick',draft);
  const dialog = $('confirmAdd');
  const roots = suggestHosts(hosts);
  const canShorten = roots.length !== hosts.length || roots.some((name,i)=>name !== hosts[i]);
  let selected;
  function preview() {
    const exact = $('confirmKind').value === 'exact';
    $('mainDomainRow').hidden = exact || !canShorten;
    selected = !exact && $('mainDomain').checked ? roots : hosts;
    $('confirmTitle').textContent = selected.length === 1 ? t('confirmAdd') : t('confirmMany',selected.length);
    $('confirmHosts').replaceChildren(...selected.map(name=>element('li',name)));
  }
  $('confirmTarget').textContent = t('target',$('proxy').selectedOptions[0].text);
  $('confirmKind').value = 'suffix';
  $('mainDomain').checked = true;
  $('mainDomain').onchange = $('confirmKind').onchange = preview;
  preview();
  $('confirmHint').textContent = state.active === 'auto'
    ? t('addHint') : t('switchHint');
  $('applyAdd').onclick = () => {
    if (busy || !dialog.open) return;
    const kind = $('confirmKind').value;
    dialog.close();
    update('quick',{...draft,hosts:selected,kind});
  };
  dialog.showModal();
}
$('cancelAdd').onclick = ()=>$('confirmAdd').close();
function button(title,text,fn) {
  const node = element('button',text,'text');
  node.title = title;
  node.setAttribute('aria-label',title);
  node.onclick = fn;
  return node;
}
function render() {
  const {cfg,active,blocked,temps} = state;
  const global = cfg.profiles.some(p=>p.id===active);
  $('status').textContent = global ? t('global')+' · '+status(state) : status(state);
  $('status').classList.toggle('live', !['off','unknown'].includes(active));
  $('release').hidden = active === 'off' && !blocked;
  $('modes').disabled = Boolean(blocked);
  $('auto').checked = active === 'auto';
  $('direct').checked = active === 'direct';
  $('global').checked = global;
  $('global').disabled = !cfg.profiles.length;
  $('proxyRow').hidden = !cfg.profiles.length;
  $('setup').hidden = Boolean(cfg.profiles.length);
  $('proxy').replaceChildren(...cfg.profiles.map(p=>new Option(p.name+' · '+description(p),p.id)));
  $('proxy').value = global ? active : cfg.preferred;
  $('proxy').disabled = Boolean(blocked);
  $('summary').textContent = active === 'auto' ? t('ruleCount',cfg.rules.filter(r=>r.enabled).length,targetName(cfg,cfg.fallback))
    : global ? t('globalHint') : active === 'direct' ? t('directHint') : t('pickMode');
  $('current').hidden = !host();
  $('host').textContent = host();
  const temporary = temps.find(t=>t.until > Date.now() && matchesHost(t,host()));
  const i = matchRule(cfg,host());
  const rule = cfg.rules[i];
  $('matched').textContent = active !== 'auto' ? t('current',status(state))
    : temporary ? t('tempRule',temporary.host)+' → '+targetName(cfg,temporary.target)
    : (rule ? t('match',i+1,rule.host) : t('fallback'))+' → '+targetName(cfg,rule?.target ?? cfg.fallback);
  $('add').disabled = $('temp').disabled = disabled();
  $('temporary').replaceChildren();
  for (const entry of temps) {
    const row = element('div',null,'flex');
    const label=entry.kind==='suffix' ? t('includesSub',entry.host) : entry.host;
    const minutes=Math.max(1,Math.ceil((entry.until-Date.now())/60000));
    row.append(element('span',t('remaining',label,minutes)),
      button(t('removeTemp',entry.host),t('cancel'),()=>update('cancelTemp',{host:entry.host})));
    $('temporary').append(row);
  }
  $('undo').hidden = !state.canUndo;
}
function selection() {
  const count = checked().length;
  const total = $('failures').querySelectorAll('input').length;
  $('all').checked = count === total;
  $('all').indeterminate = count>0 && count<total;
  $('batch').disabled = $('temporaryBatch').disabled = disabled() || !count;
  $('batch').textContent = t('batch',count);
}
async function diagnostics() {
  if (!state) return;
  const generation = ++renderId;
  const {enabled,rows,timeoutSeconds} = await request('diagnostics',{tabId:tab?.id});
  if (generation !== renderId) return;
  $('monitor').checked = enabled;
  const waiting = rows.filter(row=>row.waiting).length;
  const errors = rows.filter(row=>row.count).length;
  $('heading').textContent = waiting && errors ? t('mixed',errors,waiting)
    : waiting ? t('pending',waiting) : errors ? t('failed',errors) : t('failures');
  $('heading').classList.toggle('warn',Boolean(rows.length));
  const idle = timeoutSeconds ? t('timed',timeoutSeconds) : t('errorsOnly');
  $('hint').textContent = !enabled ? t('monitorHint') : waiting ? t('slowHint',timeoutSeconds)
    : errors ? t('errorsHint') : idle;
  $('bulk').hidden = !rows.length;
  $('autoNote').hidden = !(host() || rows.length) || !target();
  const root = $('failures');
  const previous = new Map([...root.querySelectorAll('input')].map(n=>[n.value,n.checked]));
  const opened = new Set([...root.querySelectorAll('details[open]')].map(n=>n.dataset.host));
  root.replaceChildren();
  for (const row of rows) {
    const wrap = element('div',null,'failure flex');
    const box = element('input');
    box.type = 'checkbox';
    box.value = row.host;
    box.setAttribute('aria-label',t('select',row.host));
    box.checked = previous.get(row.host) ?? !row.items[0].proxyError;
    box.onchange = selection;
    const details = element('details');
    details.dataset.host = row.host;
    details.open = opened.has(row.host);
    const head = element('summary');
    const summary = [];
    if (row.count) summary.push(t('errorCount',t(row.items[0].code),row.count));
    if (row.waiting) summary.push(t('waitingCount',row.waiting));
    head.append(element('strong',row.host),element('small',summary.join(' · ')));
    details.append(head);
    for (const item of row.items) details.append(element('p',item.url+' · '+(item.code==='waiting' ? t('waiting') : item.code)));
    const actions = element('div',null,'flex actions-error');
    actions.append(button(t('copyHost',row.host),t('copy'),()=>copy(row.host)),
      button(t('ignoreHost',row.host),t('ignore'),()=>update('ignore',{host:row.host})));
    details.append(actions);
    const add = button(t('addHost',row.host),'＋',()=>addProxy([row.host]));
    add.classList.add('add-one');
    add.disabled = disabled();
    wrap.append(box,details,add);
    root.append(wrap);
  }
  selection();
}
async function update(type='read',details={}) {
  if (busy) { if (type==='read') pending=true; return; }
  busy=true;
  $('applyAdd').disabled=true;
  try {
    if (type==='read') [tab] = await chrome.tabs.query({currentWindow:true,active:true});
    state = await request(type,{revision:state?.revision,...details});
    if (type!=='read') $('notice').textContent=state.warning ?? '';
    render();
    await diagnostics();
  } catch (e) {
    $('notice').textContent = e.message;
    if (type !== 'read') pending = true;
  }
  finally {
    busy=false;
    $('applyAdd').disabled=false;
    if (pending) { pending=false; update(); }
  }
}
async function copy(name) {
  try { await navigator.clipboard.writeText(name); }
  catch { $('notice').textContent = t('copyFailed'); }
}
$('modes').onchange = e=>update('switch',{...pageRef(),mode:e.target.value==='global'?target():e.target.value});
$('proxy').onchange = ()=>update('prefer',{...pageRef(),target:target()});
$('add').onclick = ()=>addProxy([host()]);
$('temp').onclick = ()=>addProxy([host()],true);
$('undo').onclick = ()=>update('undo');
$('copy').onclick = ()=>copy(host());
$('all').onchange = ()=>{
  for (const box of $('failures').querySelectorAll('input')) box.checked = $('all').checked;
  selection();
};
$('batch').onclick = ()=>addProxy(checked());
$('temporaryBatch').onclick = ()=>addProxy(checked(),true);
$('release').onclick = ()=>update('release');
$('settings').onclick = $('manage').onclick = $('setup').onclick = ()=>chrome.runtime.openOptionsPage();
$('monitor').onchange = async () => {
  const want = $('monitor').checked;
  $('monitor').disabled = true;
  try {
    if (want && !await chrome.permissions.request(grants)) throw new Error(t('refused'));
    const result = await request('monitor',{enabled:want});
    if (want && !result.enabled) throw new Error(t('partial'));
    if (!want && !await chrome.permissions.remove(grants)) {
      throw new Error(t('stopped'));
    }
    $('notice').textContent='';
  } catch(e) { $('notice').textContent=e.message; }
  finally { $('monitor').disabled=false; await diagnostics(); }
};
chrome.storage.session.onChanged.addListener(changes=>{
  if (changes['failures:'+tab?.id] || changes['slow:'+tab?.id]) diagnostics();
});
observe(()=>update());
update();
