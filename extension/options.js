import { $, element, request, observe, status } from './common.js';
import { description, matchRule, normalize, targetName, ruleKey } from './model.js';
import { t, initLanguage, setLanguage } from './i18n.js';
import { mergeConfigs, configDiff } from './backup.js';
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
let state, edit, testedHost, importDraft;
const selectedRules = new Set();
let visibleRuleKeys = [];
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
function syncRuleSelection() {
  const count = selectedRules.size;
  $('selectedRules').textContent = count ? t('opt_selected_rules',count) : '';
  for (const id of ['enableSelectedRules','disableSelectedRules','bulkRuleTarget','applyBulkTarget','deleteSelectedRules']) {
    $(id).disabled = !count;
  }
  const selectedVisible = visibleRuleKeys.filter(key=>selectedRules.has(key)).length;
  $('selectVisibleRules').checked = visibleRuleKeys.length > 0 && selectedVisible === visibleRuleKeys.length;
  $('selectVisibleRules').indeterminate = selectedVisible > 0 && selectedVisible < visibleRuleKeys.length;
  $('selectVisibleRules').disabled = !visibleRuleKeys.length;
}
function renderRules() {
  const {cfg} = state;
  const rows = $('rules');
  const query = $('ruleSearch').value.trim().toLowerCase();
  const valid = new Set(cfg.rules.map(ruleKey));
  for (const key of selectedRules) if (!valid.has(key)) selectedRules.delete(key);
  visibleRuleKeys = [];
  rows.replaceChildren();
  cfg.rules.forEach((r, i) => {
    const kind = t(kinds[r.kind].label);
    const target = targetName(cfg, r.target);
    const enabledText = t(r.enabled ? 'opt_enabled' : 'opt_disabled');
    if (query && ![r.host, r.kind, kind, target, enabledText].some(value => value.toLowerCase().includes(query))) return;
    const key = ruleKey(r);
    visibleRuleKeys.push(key);
    const row = element('li', null, 'item');
    const selected = element('input',null,'rule-select');
    selected.type = 'checkbox';
    selected.dataset.key = key;
    selected.checked = selectedRules.has(key);
    selected.setAttribute('aria-label',t('opt_select_rule',r.host));
    selected.onchange = () => {
      if (selected.checked) selectedRules.add(key);
      else selectedRules.delete(key);
      syncRuleSelection();
    };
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
    row.append(selected, info, element('span', target, 'target'), toggle, actions);
    rows.append(row);
  });
  if (!rows.children.length) {
    const message = t(cfg.rules.length ? 'opt_no_results' : 'opt_empty_rules');
    rows.append(element('li', message, 'empty'));
  }
  syncRuleSelection();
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
  targets($('bulkRuleTarget'), $('bulkRuleTarget').value || 'direct');
  if (testedHost) renderTestResult();
}
async function run(type, details = {}) {
  if (type === 'read' && ($('editor').open || $('importPreview').open)) return false;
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
function changeSelected(change) {
  if (!selectedRules.size) return;
  return save(cfg => {
    for (const rule of cfg.rules) if (selectedRules.has(ruleKey(rule))) change(rule);
  });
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
function downloadConfig(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify({schemaVersion:1,...data}, null, 2) + '\n'], {type: 'application/json'}));
  const link = element('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportConfig() {
  downloadConfig(state.cfg,'localswitch-config.json');
  reportBackup(t('opt_export_success'));
}
function importChangeLabel(change) {
  const sections = {profiles:'opt_profiles',rules:'opt_auto',ignored:'opt_ignored_title',settings:'opt_import_settings'};
  const settings = {fallback:'opt_fallback',preferred:'opt_preferred_proxy',timeoutSeconds:'opt_timeout_label'};
  const actions = {add:'opt_import_add',update:'opt_import_update',remove:'opt_import_remove'};
  const name = change.key === 'order' ? t('opt_import_rule_order')
    : change.section === 'profiles' ? (change.after?.name ?? change.before?.name ?? change.key)
    : change.section === 'settings' ? t(settings[change.key]) : change.key;
  return t(actions[change.action])+' · '+t(sections[change.section])+' · '+name;
}
function renderImportPreview() {
  if (!importDraft) return;
  let changes;
  $('importError').textContent = '';
  try {
    importDraft.next = importDraft.mode === 'merge'
      ? mergeConfigs(state.cfg,importDraft.data) : normalize(importDraft.data);
    changes = configDiff(state.cfg,importDraft.next);
  } catch (error) {
    importDraft.next = undefined;
    $('importSummary').textContent = '';
    $('importChanges').replaceChildren();
    $('importError').textContent = error.message;
    $('applyImport').disabled = true;
    return;
  }
  const counts = {add:0,update:0,remove:0};
  for (const change of changes) counts[change.action]++;
  $('importSummary').textContent = changes.length
    ? t('opt_import_changes',counts.add,counts.update,counts.remove) : t('opt_import_no_changes');
  $('importChanges').replaceChildren(...changes.map(change=>element('p',importChangeLabel(change))));
  $('applyImport').disabled = !changes.length;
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
    importDraft = {data,revision,mode:'replace'};
    $('importReplace').checked = true;
    $('importMerge').checked = false;
    renderImportPreview();
    $('importPreview').showModal();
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
$('selectVisibleRules').onchange = event => {
  for (const key of visibleRuleKeys) {
    if (event.target.checked) selectedRules.add(key);
    else selectedRules.delete(key);
  }
  for (const box of $('rules').querySelectorAll('.rule-select')) box.checked = event.target.checked;
  syncRuleSelection();
};
$('enableSelectedRules').onclick = () => changeSelected(rule => { rule.enabled = true; });
$('disableSelectedRules').onclick = () => changeSelected(rule => { rule.enabled = false; });
$('applyBulkTarget').onclick = () => {
  const target = $('bulkRuleTarget').value;
  changeSelected(rule => { rule.target = target; });
};
$('deleteSelectedRules').onclick = () => {
  if (busy || !selectedRules.size || !confirm(t('opt_confirm_delete_selected',selectedRules.size))) return;
  save(cfg => { cfg.rules = cfg.rules.filter(rule=>!selectedRules.has(ruleKey(rule))); });
};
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
$('importReplace').onchange = $('importMerge').onchange = () => {
  if (!importDraft) return;
  importDraft.mode = $('importMerge').checked ? 'merge' : 'replace';
  renderImportPreview();
};
$('cancelImportPreview').onclick = () => $('importPreview').close();
$('importPreview').onclose = () => {
  if (!importDraft) return;
  importDraft = undefined;
  run('read');
};
$('applyImport').onclick = async () => {
  if (!importDraft || busy || $('applyImport').disabled) return;
  const {next,revision} = importDraft;
  importDraft = undefined;
  $('importPreview').close();
  downloadConfig(state.cfg,'localswitch-before-import.json');
  if (await run('save',{data:next,revision})) reportBackup(t('opt_import_success'));
  else {
    reportBackup($('notice').textContent,true);
    await run('read');
  }
};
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
