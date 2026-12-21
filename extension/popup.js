import { $, element, request, observe, status } from './common.js';
import { description, matchRule, matchesHost, targetName } from './model.js';
import { suggestHosts } from './domain.js';
import { grants, siteHost } from './diagnostics.js';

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
    $('confirmTitle').textContent = selected.length === 1 ? '确认加入代理' : '确认加入代理（'+selected.length+' 个域名）';
    $('confirmHosts').replaceChildren(...selected.map(name=>element('li',name)));
  }
  $('confirmTarget').textContent = '目标代理 · '+$('proxy').selectedOptions[0].text;
  $('confirmKind').value = 'suffix';
  $('mainDomain').checked = true;
  $('mainDomain').onchange = $('confirmKind').onchange = preview;
  preview();
  $('confirmHint').textContent = state.active === 'auto'
    ? '规则将置顶并刷新当前页面。' : '规则将置顶，切换到自动模式并刷新当前页面。';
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
  $('status').textContent = global ? '全局 · '+status(state) : status(state);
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
  $('summary').textContent = active === 'auto' ? cfg.rules.filter(r=>r.enabled).length+' 条规则 · 默认'+targetName(cfg,cfg.fallback)
    : global ? '所有可代理的请求使用所选代理' : active === 'direct' ? '直接连接，不使用代理' : '选择模式后生效';
  $('current').hidden = !host();
  $('host').textContent = host();
  const temporary = temps.find(t=>t.until > Date.now() && matchesHost(t,host()));
  const i = matchRule(cfg,host());
  const rule = cfg.rules[i];
  $('matched').textContent = active !== 'auto' ? '当前 · '+status(state)
    : temporary ? '临时规则 · '+temporary.host+' → '+targetName(cfg,temporary.target)
    : (rule ? '第 '+(i+1)+' 条 · '+rule.host : '默认规则')+' → '+targetName(cfg,rule?.target ?? cfg.fallback);
  $('add').disabled = $('temp').disabled = disabled();
  $('temporary').replaceChildren();
  for (const t of temps) {
    const row = element('div',null,'flex');
    row.append(element('span',t.host+(t.kind==='suffix'?' 及其子域名':'')+' · 剩余 '+Math.max(1,Math.ceil((t.until-Date.now())/60000))+' 分钟'),
      button('取消临时代理 '+t.host,'取消',()=>update('cancelTemp',{host:t.host})));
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
  $('batch').textContent = '将选中域名加入代理并刷新（'+count+'）';
}
async function diagnostics() {
  if (!state) return;
  const generation = ++renderId;
  const {enabled,rows} = await request('diagnostics',{tabId:tab?.id});
  if (generation !== renderId) return;
  $('monitor').checked = enabled;
  $('heading').textContent = rows.length ? rows.length+' 个域名加载失败' : '失败请求';
  $('heading').classList.toggle('warn',Boolean(rows.length));
  $('hint').textContent = !enabled ? '授权读取 HTTP 和 HTTPS 网站的请求后启用。失败记录仅留在本机会话，关闭监控将撤销授权。'
    : rows.length ? '展开查看脱敏 URL。建议先检查代理连接错误。' : '尚未捕获失败请求。刚开启时，请刷新当前页面。';
  $('bulk').hidden = !rows.length;
  $('autoNote').hidden = !(host() || rows.length) || !target();
  $('autoNote').textContent = '默认使用主域名及其子域名，确认时可调整。';
  const root = $('failures');
  const previous = new Map([...root.querySelectorAll('input')].map(n=>[n.value,n.checked]));
  const opened = new Set([...root.querySelectorAll('details[open]')].map(n=>n.dataset.host));
  root.replaceChildren();
  for (const row of rows) {
    const wrap = element('div',null,'failure flex');
    const box = element('input');
    box.type = 'checkbox';
    box.value = row.host;
    box.setAttribute('aria-label','选择 '+row.host);
    box.checked = previous.get(row.host) ?? !row.items[0].proxyError;
    box.onchange = selection;
    const details = element('details');
    details.dataset.host = row.host;
    details.open = opened.has(row.host);
    const head = element('summary');
    head.append(element('strong',row.host),element('small',row.items[0].reason+' · '+row.count+' 次'));
    details.append(head);
    for (const item of row.items) details.append(element('p',item.url+' · '+item.code));
    const actions = element('div',null,'flex actions-error');
    actions.append(button('复制 '+row.host,'复制域名',()=>copy(row.host)),
      button('忽略 '+row.host,'忽略',()=>update('ignore',{host:row.host})));
    details.append(actions);
    const add = button('加入代理并刷新 '+row.host,'＋',()=>addProxy([row.host]));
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
  catch { $('notice').textContent = '请手动复制域名。'; }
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
    if (want && !await chrome.permissions.request(grants)) throw new Error('未授权监控，仍可手动添加规则。');
    const result = await request('monitor',{enabled:want});
    if (want && !result.enabled) throw new Error('授权不完整，请检查扩展的网站访问权限。');
    if (!want && !await chrome.permissions.remove(grants)) {
      throw new Error('已停止监控。请在扩展详情中核对网站访问权限。');
    }
    $('notice').textContent='';
  } catch(e) { $('notice').textContent=e.message; }
  finally { $('monitor').disabled=false; await diagnostics(); }
};
chrome.storage.session.onChanged.addListener(changes=>{
  if (changes['failures:'+tab?.id]) diagnostics();
});
observe(()=>update());
update();
