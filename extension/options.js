import { $, element, request, observe, status } from './common.js';
import { description, matchRule, normalize, targetName } from './model.js';

const kinds = {
  suffix: {label: '域名及其子域名', field: '域名', example: 'example.com', hint: '匹配 example.com 及任意层级的子域名。'},
  exact: {label: '仅此域名', field: '域名', example: 'example.com', hint: '只匹配 example.com。'},
  wildcard: {label: '通配符', field: '域名模式', example: '*.example.com', hint: '* 匹配任意数量的字符，? 匹配一个字符。'},
  regex: {
    label: '正则表达式', field: '域名正则', example: '^api\\d+\\.example\\.com$',
    hint: '仅匹配域名，限 160 个 ASCII 字符、两个量词，不支持反向引用、断言或重复组。',
  },
};
const maxImportSize = 1024 * 1024;
let state, edit, testedHost;
let busy = false;
let pendingRead = false;
let activeRead;

function button(label, action, title = label) {
  const node = element('button', label, 'text');
  node.type = 'button';
  node.onclick = action;
  node.title = title;
  node.setAttribute('aria-label', title);
  return node;
}
function targets(select, selected) {
  select.replaceChildren(new Option('直接连接', 'direct'));
  for (const p of state.cfg.profiles) select.add(new Option(p.name, p.id));
  select.value = selected;
}
function renderProfiles(cfg, active) {
  const rows = $('profiles');
  rows.replaceChildren();
  if (!cfg.profiles.length) rows.append(element('p', '还没有情景模式。添加本机代理的协议、地址和端口即可开始。', 'empty'));
  cfg.profiles.forEach((p, i) => {
    const row = element('div', null, 'item');
    const info = element('div');
    info.append(element('strong', p.name), element('small', description(p)));
    row.append(info);
    if (active === p.id) row.append(element('small', '使用中', 'active'));
    row.append(button('编辑', () => openEditor('profiles', i), '编辑 ' + p.name),
      button('删除', () => remove('profiles', i), '删除 ' + p.name));
    rows.append(row);
  });
}
function renderRules() {
  const {cfg} = state;
  const rows = $('rules');
  const query = $('ruleSearch').value.trim().toLowerCase();
  rows.replaceChildren();
  cfg.rules.forEach((r, i) => {
    const kind = kinds[r.kind].label;
    const target = targetName(cfg, r.target);
    const enabledText = r.enabled ? '已启用' : '已停用';
    if (query && ![r.host, r.kind, kind, target, enabledText].some(value => value.toLowerCase().includes(query))) return;
    const row = element('li', null, 'item');
    const info = element('div');
    info.append(element('strong', r.host), element('small', kind));
    const toggle = element('label', null, 'checkbox');
    const enabled = element('input');
    enabled.type = 'checkbox';
    enabled.checked = r.enabled;
    enabled.setAttribute('aria-label', '启用 ' + r.host);
    enabled.onchange = () => {
      if (busy) enabled.checked = r.enabled;
      else save(({rules}) => { rules[i].enabled = enabled.checked; });
    };
    toggle.append(enabled, enabledText);
    const actions = element('span', null, 'rule-buttons');
    const up = button('↑', () => move(i, -1), '上移 ' + r.host);
    const down = button('↓', () => move(i, 1), '下移 ' + r.host);
    up.disabled = i === 0;
    down.disabled = i === cfg.rules.length - 1;
    actions.append(up, down,
      button('编辑', () => openEditor('rules', i), '编辑 ' + r.host),
      button('删除', () => remove('rules', i), '删除 ' + r.host));
    row.append(info, element('span', target, 'target'), toggle, actions);
    rows.append(row);
  });
  if (!rows.children.length) {
    const message = cfg.rules.length ? '没有符合搜索条件的规则。' : '尚无规则。自动切换将使用下方的默认目标。';
    rows.append(element('li', message, 'empty'));
  }
}
function renderIgnored(ignored) {
  const rows = $('ignored');
  rows.replaceChildren();
  if (!ignored.length) rows.append(element('li', '尚无忽略的域名。', 'empty'));
  ignored.forEach((host, i) => {
    const row = element('li', null, 'item');
    const info = element('div');
    info.append(element('strong', host));
    row.append(info, button('移除', () => save(cfg => cfg.ignored.splice(i, 1)), '移除 ' + host));
    rows.append(row);
  });
}
function render() {
  const {cfg, active} = state;
  $('status').textContent = status(state);
  $('status').classList.toggle('live', !['off', 'unknown'].includes(active));
  $('release').hidden = active === 'off' && !state.blocked;
  for (const id of ['addProfile', 'addRule', 'ruleSearch', 'fallback', 'testUrl', 'testRule', 'exportConfig', 'importConfig', 'erase']) {
    $(id).disabled = false;
  }
  renderProfiles(cfg, active);
  renderRules();
  renderIgnored(cfg.ignored);
  targets($('fallback'), cfg.fallback);
  if (testedHost) renderTestResult();
}
async function run(type, details = {}) {
  if (type === 'read' && $('editor').open) return false;
  if (busy) {
    if (type === 'read') pendingRead = true;
    return false;
  }
  const initialRead = !state;
  busy = true;
  try {
    const response = request(type, {revision: state?.revision, ...details});
    if (type === 'read') activeRead = response;
    state = await response;
    if (type !== 'read' || initialRead) $('notice').textContent = '';
    if ($('editor').open) $('editor').close();
    render();
    return true;
  } catch (error) {
    $($('editor').open ? 'error' : 'notice').textContent = error.message;
    if (state) {
      $('fallback').value = state.cfg.fallback;
      renderRules();
    }
    return false;
  } finally {
    activeRead = undefined;
    busy = false;
    if (pendingRead) {
      pendingRead = false;
      run('read');
    }
  }
}
function save(change) {
  if (busy) return;
  const next = structuredClone(state.cfg);
  change(next);
  let data;
  try {
    data = normalize(next);
  } catch (error) {
    $($('editor').open ? 'error' : 'notice').textContent = error.message;
    $('fallback').value = state.cfg.fallback;
    renderRules();
    return;
  }
  return run('save', {data});
}
function move(i, delta) {
  save(({rules}) => {
    [rules[i], rules[i + delta]] = [rules[i + delta], rules[i]];
  });
}
function remove(key, i) {
  if (busy) return;
  const {cfg} = state;
  const entry = cfg[key][i];
  if (key === 'profiles' && (cfg.fallback === entry.id || cfg.rules.some(r => r.target === entry.id))) {
    $('notice').textContent = '此模式仍用于自动切换，请先修改相关规则或默认目标。';
    return;
  }
  if (confirm('删除“' + (entry.name ?? entry.host) + '”？')) {
    save(next => {
      next[key].splice(i, 1);
      if (key === 'profiles' && next.preferred === entry.id) next.preferred = '';
    });
  }
}
function updatePatternHint() {
  const kind = $('kind').value;
  const {field, example, hint} = kinds[kind];
  $('domainLabel').textContent = field;
  $('domain').placeholder = example;
  $('patternHint').textContent = hint;
}
function openEditor(key, index) {
  if (!state || busy) return;
  const profile = key === 'profiles';
  const record = state.cfg[key][index];
  edit = {key, index, record};
  $('form').reset();
  $('error').textContent = '';
  $('editorTitle').textContent = (record ? '编辑' : '添加') + (profile ? '情景模式' : '分流规则');
  $('profileFields').hidden = $('profileFields').disabled = !profile;
  $('ruleFields').hidden = $('ruleFields').disabled = profile;
  if (profile && record) {
    for (const field of ['name', 'host', 'scheme', 'port']) $(field).value = record[field];
  } else if (!profile) {
    $('domain').value = record?.host ?? '';
    $('kind').value = record?.kind ?? 'suffix';
    $('enabled').checked = record?.enabled ?? true;
    updatePatternHint();
    targets($('target'), record?.target ?? state.cfg.profiles[0]?.id ?? 'direct');
  }
  $('editor').showModal();
  $(profile ? 'name' : 'domain').focus();
}
function renderTestResult() {
  const {cfg} = state;
  const index = matchRule(cfg, testedHost);
  const rule = cfg.rules[index];
  const target = targetName(cfg, rule?.target ?? cfg.fallback);
  $('testResult').classList.remove('invalid');
  $('testResult').textContent = rule
    ? testedHost + ' 命中第 ' + (index + 1) + ' 条规则「' + rule.host + '」，连接目标为' + target + '。'
    : testedHost + ' 未命中规则，使用默认目标' + target + '。';
}
function testUrl() {
  const value = $('testUrl').value.trim();
  testedHost = '';
  try {
    if (!value || /^[/\\?#]/.test(value)) throw new Error();
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : 'https://' + value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error();
    testedHost = url.hostname;
  } catch {
    $('testResult').classList.add('invalid');
    $('testResult').textContent = '请输入有效的 HTTP、HTTPS 网址或域名。';
    return;
  }
  renderTestResult();
}
function reportBackup(message, invalid = false) {
  $('backupNotice').textContent = message;
  $('backupNotice').classList.toggle('invalid', invalid);
}
function exportConfig() {
  const url = URL.createObjectURL(new Blob([JSON.stringify(state.cfg, null, 2) + '\n'], {type: 'application/json'}));
  const link = element('a');
  link.href = url;
  link.download = 'localswitch-config.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  reportBackup('已导出配置。');
}
async function importConfig(file) {
  if (!file) return;
  const revision = state.revision;
  try {
    if (file.size > maxImportSize) throw new Error('JSON 配置文件不能超过 1 MiB。');
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error('无法解析 JSON 配置文件。');
    }
    const data = normalize(parsed);
    // Returning from the file picker can start a focus-driven refresh.
    if (activeRead) await activeRead.catch(() => {});
    if (revision !== state.revision) throw new Error('当前配置已更新，请重新导入。');
    if (busy) throw new Error('配置正在更新，请稍后重新导入。');
    reportBackup('');
    if (!confirm('用此 JSON 文件替换当前本机配置（' + data.profiles.length + ' 个模式、' + data.rules.length + ' 条规则）？')) return;
    if (await run('save', {data, revision})) reportBackup('已导入配置。');
    else reportBackup($('notice').textContent, true);
  } catch (error) {
    reportBackup(error instanceof TypeError ? 'JSON 配置结构无效。' : error.message, true);
  }
}
$('form').onsubmit = event => {
  event.preventDefault();
  const {key, index, record} = edit;
  const value = key === 'profiles' ? {
    id: record?.id ?? crypto.randomUUID(), name: $('name').value, scheme: $('scheme').value,
    host: $('host').value, port: $('port').valueAsNumber,
  } : {host: $('domain').value, kind: $('kind').value, target: $('target').value, enabled: $('enabled').checked};
  save(cfg => { cfg[key][index ?? cfg[key].length] = value; });
};
$('cancel').onclick = () => $('editor').close();
$('editor').onclose = () => run('read');
$('addProfile').onclick = () => openEditor('profiles');
$('addRule').onclick = () => openEditor('rules');
$('kind').onchange = updatePatternHint;
$('ruleSearch').oninput = renderRules;
$('testRule').onclick = testUrl;
$('testUrl').oninput = () => {
  testedHost = '';
  $('testResult').textContent = '';
};
$('testUrl').onkeydown = event => {
  if (event.key === 'Enter') testUrl();
};
$('fallback').onchange = event => {
  if (busy) event.target.value = state.cfg.fallback;
  else save(cfg => { cfg.fallback = event.target.value; });
};
$('exportConfig').onclick = exportConfig;
$('importConfig').onclick = () => $('importFile').click();
$('importFile').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  importConfig(file);
};
$('release').onclick = () => run('release');
$('erase').onclick = () => {
  if (confirm('释放代理控制权并永久删除所有本机配置？')) run('release', {erase: true});
};
observe(() => run('read'));
run('read');
