import { $, element, request, observe, status } from './common.js';
import { description, matchRule, normalize, targetName } from './model.js';
import { t, initLanguage, setLanguage } from './i18n.js';
import { messages } from './options-messages.js';

const language = await initLanguage(messages);
$('language').value = language;
$('language').disabled = false;
$('language').onchange = async event => {
  const select = event.target;
  select.disabled = true;
  try {
    await setLanguage(select.value);
  } catch {
    select.value = language;
    $('notice').textContent = t('opt_language_error');
  } finally {
    select.disabled = false;
  }
};

const kinds = {
  suffix: {label: 'opt_kind_suffix', field: 'opt_field_domain', example: 'example.com', hint: 'opt_hint_suffix'},
  exact: {label: 'opt_kind_exact', field: 'opt_field_domain', example: 'example.com', hint: 'opt_hint_exact'},
  wildcard: {label: 'opt_kind_wildcard', field: 'opt_field_wildcard', example: '*.example.com', hint: 'opt_hint_wildcard'},
  regex: {
    label: 'opt_kind_regex', field: 'opt_field_regex', example: '^api\\d+\\.example\\.com$', hint: 'opt_hint_regex',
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
  select.replaceChildren(new Option(targetName(state.cfg, 'direct'), 'direct'));
  for (const p of state.cfg.profiles) select.add(new Option(p.name, p.id));
  select.value = selected;
}
function renderProfiles(cfg, active) {
  const rows = $('profiles');
  rows.replaceChildren();
  if (!cfg.profiles.length) rows.append(element('p', t('opt_empty_profiles'), 'empty'));
  cfg.profiles.forEach((p, i) => {
    const row = element('div', null, 'item');
    const info = element('div');
    info.append(element('strong', p.name), element('small', description(p)));
    row.append(info);
    if (active === p.id) row.append(element('small', t('opt_active'), 'active'));
    row.append(button(t('opt_edit'), () => openEditor('profiles', i), t('opt_edit_item', p.name)),
      button(t('opt_delete'), () => remove('profiles', i), t('opt_delete_item', p.name)));
    rows.append(row);
  });
}
function renderRules() {
  const {cfg} = state;
  const rows = $('rules');
  const query = $('ruleSearch').value.trim().toLowerCase();
  rows.replaceChildren();
  cfg.rules.forEach((r, i) => {
    const kind = t(kinds[r.kind].label);
    const target = targetName(cfg, r.target);
    const enabledText = t(r.enabled ? 'opt_enabled' : 'opt_disabled');
    if (query && ![r.host, r.kind, kind, target, enabledText].some(value => value.toLowerCase().includes(query))) return;
    const row = element('li', null, 'item');
    const info = element('div');
    info.append(element('strong', r.host), element('small', kind));
    const toggle = element('label', null, 'checkbox');
    const enabled = element('input');
    enabled.type = 'checkbox';
    enabled.checked = r.enabled;
    enabled.setAttribute('aria-label', t('opt_enable_item', r.host));
    enabled.onchange = () => {
      if (busy) enabled.checked = r.enabled;
      else save(({rules}) => { rules[i].enabled = enabled.checked; });
    };
    toggle.append(enabled, enabledText);
    const actions = element('span', null, 'rule-buttons');
    const up = button('↑', () => move(i, -1), t('opt_move_up', r.host));
    const down = button('↓', () => move(i, 1), t('opt_move_down', r.host));
    up.disabled = i === 0;
    down.disabled = i === cfg.rules.length - 1;
    actions.append(up, down,
      button(t('opt_edit'), () => openEditor('rules', i), t('opt_edit_item', r.host)),
      button(t('opt_delete'), () => remove('rules', i), t('opt_delete_item', r.host)));
    row.append(info, element('span', target, 'target'), toggle, actions);
    rows.append(row);
  });
  if (!rows.children.length) {
    const message = t(cfg.rules.length ? 'opt_no_results' : 'opt_empty_rules');
    rows.append(element('li', message, 'empty'));
  }
}
function renderIgnored(ignored) {
  const rows = $('ignored');
  rows.replaceChildren();
  if (!ignored.length) rows.append(element('li', t('opt_empty_ignored'), 'empty'));
  ignored.forEach((host, i) => {
    const row = element('li', null, 'item');
    const info = element('div');
    info.append(element('strong', host));
    row.append(info, button(t('opt_remove'), () => save(cfg => cfg.ignored.splice(i, 1)), t('opt_remove_item', host)));
    rows.append(row);
  });
}
function render() {
  const {cfg, active} = state;
  $('status').textContent = status(state);
  $('status').classList.toggle('live', !['off', 'unknown'].includes(active));
  $('release').hidden = active === 'off' && !state.blocked;
  for (const id of ['addProfile', 'addRule', 'ruleSearch', 'fallback', 'testUrl', 'testRule', 'exportConfig', 'importConfig', 'erase', 'timeoutSeconds', 'saveTimeout']) {
    $(id).disabled = false;
  }
  if ($('timeoutSeconds').defaultValue !== String(cfg.timeoutSeconds)) {
    $('timeoutSeconds').defaultValue = $('timeoutSeconds').value = String(cfg.timeoutSeconds);
    $('timeoutSeconds').setCustomValidity('');
    $('timeoutStatus').textContent = '';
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
    $('notice').textContent = t('opt_profile_in_use');
    return;
  }
  if (confirm(t('opt_confirm_delete', entry.name ?? entry.host))) {
    save(next => {
      next[key].splice(i, 1);
      if (key === 'profiles' && next.preferred === entry.id) next.preferred = '';
    });
  }
}
function updatePatternHint() {
  const kind = $('kind').value;
  const {field, example, hint} = kinds[kind];
  $('domainLabel').textContent = t(field);
  $('domain').placeholder = example;
  $('patternHint').textContent = t(hint);
}
function openEditor(key, index) {
  if (!state || busy) return;
  const profile = key === 'profiles';
  const record = state.cfg[key][index];
  edit = {key, index, record};
  $('form').reset();
  for (const id of ['name', 'port', 'domain']) $(id).setCustomValidity('');
  $('error').textContent = '';
  $('editorTitle').textContent = t(profile
    ? record ? 'opt_editor_edit_profile' : 'opt_editor_add_profile'
    : record ? 'opt_editor_edit_rule' : 'opt_editor_add_rule');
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
    ? t('opt_test_hit', testedHost, index + 1, rule.host, target)
    : t('opt_test_miss', testedHost, target);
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
    $('testResult').textContent = t('opt_test_invalid');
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
  reportBackup(t('opt_export_success'));
}
async function importConfig(file) {
  if (!file) return;
  const revision = state.revision;
  try {
    if (file.size > maxImportSize) throw new Error(t('opt_import_size'));
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (error) {
      throw new Error(t(error instanceof SyntaxError ? 'opt_import_parse' : 'opt_import_read'));
    }
    const data = normalize(parsed);
    // Returning from the file picker can start a focus-driven refresh.
    if (activeRead) await activeRead.catch(() => {});
    if (revision !== state.revision) throw new Error(t('opt_import_revision'));
    if (busy) throw new Error(t('opt_import_busy'));
    reportBackup('');
    if (!confirm(t('opt_import_confirm', data.profiles.length, data.rules.length))) return;
    if (await run('save', {data, revision})) reportBackup(t('opt_import_success'));
    else reportBackup($('notice').textContent, true);
  } catch (error) {
    reportBackup(error instanceof TypeError ? t('opt_import_invalid') : error.message, true);
  }
}
for (const [id, key] of Object.entries({
  name: 'opt_valid_name', port: 'opt_valid_port', domain: 'opt_valid_domain', timeoutSeconds: 'opt_valid_timeout',
})) {
  const input = $(id);
  input.addEventListener('invalid', () => input.setCustomValidity(t(key)));
  input.addEventListener('input', () => input.setCustomValidity(''));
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
$('timeoutSeconds').oninput = () => { $('timeoutStatus').textContent = ''; };
$('timeoutSeconds').onkeydown = event => {
  if (event.key === 'Enter') $('saveTimeout').click();
};
$('saveTimeout').onclick = async () => {
  if (!$('timeoutSeconds').reportValidity()) return;
  const seconds = $('timeoutSeconds').valueAsNumber;
  if (await save(cfg => { cfg.timeoutSeconds = seconds; })) {
    $('timeoutStatus').textContent = seconds ? t('opt_timeout_seconds', seconds) : t('opt_timeout_off');
  }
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
  if (confirm(t('opt_confirm_erase'))) run('release', {erase: true});
};
observe(() => run('read'));
run('read');
