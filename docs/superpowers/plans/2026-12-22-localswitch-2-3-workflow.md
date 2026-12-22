# LocalSwitch 2.3.0 Workflow and Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver faster per-site routing, safer rule/configuration management, and bounded diagnostic overhead as LocalSwitch 2.3.0.

**Architecture:** Keep the existing native ES-module extension and worker transaction queue. Add pure backup helpers for deterministic merge/diff behavior, extend the existing model/message interfaces for direct and temporary-rule actions, precompile PAC patterns at script initialization, and add per-tab short-lived diagnostic write coalescing with explicit flush points.

**Tech Stack:** Chrome Manifest V3, Chrome 106+, native JavaScript modules, HTML/CSS, Node.js 22 `node:test`, Playwright 1.58.2.

**Spec:** `docs/superpowers/specs/2026-12-22-localswitch-2-3-workflow-design.md`

## Global Constraints

- Preserve all existing uncommitted 2.2.1 work; do not reset, stash, commit, push, or publish.
- Required permissions remain exactly `proxy`, `storage`, `activeTab`; optional permissions remain `webRequest`, `scripting`.
- Proxy hosts remain limited to literal `127.0.0.1` and `::1`; no runtime dependency, remote request, or remote code is added.
- PAC first-match semantics, temporary-rule precedence, loopback-only endpoints, and existing readback compatibility are mandatory.
- Every new user-visible string has zh/en/ja/ko rows in the existing message modules.
- Follow TDD: write each focused test, observe its expected failure, implement, then run the relevant suite before moving on.
- Do not create a release ZIP. Final verification must use the actual extension and all existing browser suites.

## Review Focus

- A temporary request using `direct`, a numeric string, zero, or an excessive duration must be rejected before proxy/session writes; Task 1 pins this with parameterized worker tests.
- Promoting a temporary rule into a full 500-rule configuration or during a storage failure must leave the original configuration and PAC recoverable; Task 1 pins limits and Task 1's existing rollback suite remains mandatory.
- A merge producing duplicate proxy names/endpoints, dangling targets, or more than 500 rules must be rejected without partial writes; Task 3 pins pure validation and Task 4 pins disabled UI submission.
- An import confirmed after another page changed the configuration must fail with `staleConfig` and preserve the newer configuration; Task 4 adds the browser concurrency check.
- Closing monitoring with a queued diagnostic flush must cancel storage/badge work and prevent stale records from reappearing; Task 6 pins timer cancellation and queued flush no-op behavior.

---

### Task 1: Direct Rules and Temporary-Rule Worker Operations

**Files:**
- Modify: `extension/model.js:23-75,108-119,170-181`
- Modify: `extension/worker.js:77-85,140-196`
- Modify: `extension/messages.js:28-48`
- Test: `tests/model.test.js`
- Test: `tests/worker.test.js`

**Interfaces:**
- Consumes: existing `normalize(input)`, `addHosts(input, hosts, target, kind)`, worker `send(type, params)` test helper.
- Produces: `ruleKey(rule) -> string`; formal `quick` accepts `target:'direct'`; temporary `quick` accepts `minutes:5|30|60`; `promoteTemp` accepts `{host, reload?, tabId?, pageUrl?, revision}` and returns the normal loaded state.

- [ ] **Step 1: Add failing model and worker tests**

Add to `tests/model.test.js`:

```js
test('formal quick rules accept direct while addHosts still validates the target', () => {
  const next = addHosts({...cfg, rules: []}, ['direct-only.test'], 'direct');
  assert.equal(next.rules[0].target, 'direct');
  assert.equal(pac(next)('', 'a.direct-only.test'), 'DIRECT');
  assert.throws(() => addHosts(cfg, ['bad-target.test'], 'missing'));
});
```

Add to `tests/worker.test.js`:

```js
test('temporary durations are bounded and promotion is atomic and undoable', async () => {
  await send('save', {data});
  for (const minutes of [0, 1, 61, -5, 1.5, '30', null, NaN]) {
    const result = await send('quick', {hosts:['bad.test'], target:id, temporary:true, minutes});
    assert.ok(result.error, String(minutes));
  }
  for (const minutes of [5, 30, 60]) {
    const started = Date.now();
    const result = await send('quick', {hosts:['temp.test'], target:id, temporary:true, minutes});
    assert.ok(result.data.temps[0].until >= started + minutes * 60000);
    assert.ok(result.data.temps[0].until <= Date.now() + minutes * 60000);
  }
  assert.ok((await send('quick', {hosts:['bad.test'], target:'direct', temporary:true})).error);
  const promoted = await send('promoteTemp', {host:'temp.test'});
  assert.equal(promoted.data.temps.length, 0);
  assert.equal(promoted.data.cfg.rules[0].host, 'temp.test');
  assert.equal(promoted.data.cfg.rules[0].target, id);
  assert.equal(promoted.data.canUndo, true);
  const restored = await send('undo');
  assert.equal(restored.data.temps.length, 1);
  assert.equal(restored.data.cfg.rules.some(r => r.host === 'temp.test'), false);
});
```

Add a second test that fills `data.rules` to 500 valid unique entries before `promoteTemp` and asserts an error with no `temp.test` formal rule. Use the existing `failSave` flag in another assertion to prove failed promotion leaves the temporary entry and previous proxy value intact.

- [ ] **Step 2: Run the focused tests and confirm the new behavior is absent**

Run: `node --test tests/model.test.js tests/worker.test.js`
Expected: FAIL on direct target support, invalid durations currently being accepted, and unknown `promoteTemp`.

- [ ] **Step 3: Implement the model contract**

Export the shared key and allow only formal direct rules:

```js
export const ruleKey = rule => rule.kind + ':' + rule.host;

export function addHosts(input, hosts, target, kind = 'suffix') {
  check(kind === 'suffix' || kind === 'exact', t('invalidScope'));
  const cfg = normalize(input);
  check(target === 'direct' || cfg.profiles.some(p => p.id === target), t('selectProxy'));
  const names = new Set(hosts.map(domain));
  check(names.size > 0, t('selectHosts'));
  cfg.rules = [
    ...Array.from(names, host => ({kind, host, target, enabled:true})),
    ...cfg.rules.filter(r => ruleKey(r) !== ruleKey({kind, host}))
  ];
  return normalize(cfg);
}
```

Use `ruleKey(r)` for the duplicate set in `normalize()` so all consumers share exactly the same identity.

Add message rows:

```js
invalidTempDuration:['临时时长只能为 5、30 或 60 分钟。','Choose 5, 30, or 60 minutes.','5、30、60 分のいずれかを選択してください。','5분, 30분 또는 60분을 선택하세요.'],
noTemporary:['临时规则不存在或已过期。','The temporary rule is missing or expired.','一時ルールがないか、期限切れです。','임시 규칙이 없거나 만료되었습니다.']
```

- [ ] **Step 4: Implement worker validation and promotion**

In `quick`, accept `direct` only when `msg.temporary !== true`; validate `msg.minutes ?? 30` against `new Set([5,30,60])` before creating `until`. Add `promoteTemp` as a persistent operation with the same undo shape as formal quick add:

```js
case 'promoteTemp': {
  const host = domain(msg.host);
  const selected = temps.find(entry => entry.host === host);
  if (!selected) throw new Error(t('noTemporary'));
  cfg = addHosts(cfg, [host], selected.target, selected.kind ?? 'suffix');
  temps = temps.filter(entry => entry.host !== host);
  mode = 'auto';
  undo = {rules:old.cfg.rules, temps:old.temps, mode:old.active, persist:true};
  break;
}
```

Include `promoteTemp` in `updatePreferences()` triggering types. Change `refreshPage()` to treat `msg.reload === true` as the requested-reload signal while retaining every existing tab/URL/form guard. Existing `switch` and `prefer` refresh logic stays based on active-mode changes.

- [ ] **Step 5: Verify Task 1**

Run: `node --test tests/model.test.js tests/worker.test.js`
Expected: all existing and new tests PASS, including rollback and pending-navigation cases.

---

### Task 2: Popup Direct, Disable, Duration, and Promotion Controls

**Files:**
- Modify: `extension/popup.html:23-47`
- Modify: `extension/popup.js:19-55,64-105,180-257`
- Modify: `extension/popup.css:12-18,31-44`
- Modify: `extension/popup-messages.js`
- Test: `tests/diagnostics.cjs`
- Test: `tests/languages.test.js`

**Interfaces:**
- Consumes: Task 1 formal direct `quick`, `minutes`, `promoteTemp`, and generic `save` with `reload:true`.
- Produces: popup operations `addProxy(hosts, temporary=false, destination=target())`, `disableMatchedRule()`, and temporary-duration selection shared by single and batch actions.

- [ ] **Step 1: Extend browser tests before the controls exist**

In `tests/diagnostics.cjs`, after the current-site proxy scenarios, add a Playwright flow that:

```js
await popup.locator('#directSite').click();
await expectDialog(['example.com']);
assert.ok((await popup.innerText('#confirmTarget')).includes('直接连接'));
await popup.click('#applyAdd');
await checkRoute('example.com', false);
await popup.locator('#disableRule').click();
await page.waitForFunction(() => window.recovered === 1);

await popup.selectOption('#tempMinutes', '5');
await popup.click('#temp');
assert.equal(await popup.inputValue('#tempMinutes'), '5');
await popup.getByRole('button', {name:/转正式/}).click();
const promoted = await worker.evaluate(() => chrome.storage.local.get('config'));
assert.equal(promoted.config.data.rules[0].host, 'page.test');
```

Use the existing `pageRef` active-tab setup and adjust the final host/rule state explicitly so each assertion tests one action. Add a separate worker evaluation asserting a 5-minute `until` range before promotion. The test must also reload a complete page through `disableRule` and verify `enabled:false` in stored config.

- [ ] **Step 2: Run the diagnostics suite and observe missing controls**

Run: `npm run test:diagnostics`
Expected: FAIL waiting for `#directSite`; if Chromium is still absent, first run `npx playwright install chromium`, then repeat so the failure is the missing control rather than the environment.

- [ ] **Step 3: Add the controls and exact localization rows**

Add `#directSite`, `#disableRule`, and `#tempMinutes` to the current-site area. Give the duration options values `5`, `30`, `60`, with `30` selected. Add promotion buttons to each temporary row.

Add these rows and update the existing temporary label to the duration-neutral wording:

```js
directSite:['此站直连','Use direct here','このサイトは直接接続','이 사이트 직접 연결'],
disableRule:['停用命中规则并刷新','Disable matched rule & reload','一致ルールを無効化して再読み込み','일치 규칙 비활성화 및 새로고침'],
promote:['转正式','Save rule','正式ルール化','정식 규칙으로'],
promoteTemp:['将 {0} 转为正式规则','Save {0} as a permanent rule','{0} を正式ルールにする','{0}을(를) 정식 규칙으로 저장'],
tempDuration:['临时代理时长（分钟）','Temporary proxy duration in minutes','一時プロキシの時間（分）','임시 프록시 시간(분)'],
temp:['临时代理','Use temporarily','一時プロキシ','임시 프록시']
```

- [ ] **Step 4: Generalize popup drafts and render action visibility**

Capture the destination in the draft and read the confirmation target from it:

```js
function addProxy(hosts, temporary = false, destination = target()) {
  if (!hosts.length || state.blocked || (!temporary && destination !== 'direct' && disabled())) return;
  const draft = {hosts, temporary, target:destination, reload:true,
    ...pageRef(), revision:state.revision};
  if (temporary) {
    const minutes = Number($('tempMinutes').value);
    return update('quick', {...draft, minutes});
  }
  // Existing dialog preview stays unchanged except for the captured destination.
  $('confirmTarget').textContent = t('target', destination === 'direct'
    ? targetName(state.cfg, 'direct')
    : $('proxy').selectedOptions[0].text);
}
```

Keep `preview()` and `applyAdd` using the captured hosts/scope. Add `#directSite` only when the effective current destination is not direct. Add `#disableRule` only for an enabled formal rule visible in Auto with no covering temporary rule. Its handler clones `state.cfg`, sets the matched index to `{...rule,enabled:false}`, and calls:

```js
update('save', {data:next, reload:true, ...pageRef()});
```

Wire promotion with `update('promoteTemp', {host:entry.host, reload:true, ...pageRef()})`. Make single and batch temporary actions read the same duration. Use CSS grid/flex wrapping so the 376px popup does not overflow.

- [ ] **Step 5: Verify popup behavior and localization keys**

Run: `npm run test:diagnostics && node --test tests/languages.test.js`
Expected: PASS for direct routing, disable/reload, all durations, promotion/undo, redaction, existing element tests, and four-language catalog checks.

---

### Task 3: Pure Configuration Merge and Diff Module

**Files:**
- Create: `extension/backup.js`
- Create: `tests/backup.test.js`
- Modify: `extension/model.js` only if Task 1's `ruleKey` export needs reuse adjustment

**Interfaces:**
- Consumes: `normalize(input)` and `ruleKey(rule)` from `extension/model.js`.
- Produces: `mergeConfigs(current, imported) -> normalized config`; `configDiff(current, next) -> Array<{section,action,key,before,after}>` where section is `profiles|rules|ignored|settings` and action is `add|update|remove`.

- [ ] **Step 1: Write failing merge/diff tests**

Create tests with two valid profiles and rules that cover unchanged, added, updated, removed, order, and scalar changes:

```js
test('merge preserves current-only entries, overwrites matching keys, and appends new entries', () => {
  const merged = mergeConfigs(current, imported);
  assert.deepEqual(merged.rules.map(ruleKey), ['suffix:keep.test','suffix:shared.test','suffix:new.test']);
  assert.equal(merged.rules[1].target, imported.rules[0].target);
  assert.deepEqual(merged.ignored, ['keep-ignore.test','new-ignore.test']);
  assert.equal(merged.timeoutSeconds, imported.timeoutSeconds);
  const changes = configDiff(current, merged);
  assert.equal(changes.some(c => c.section === 'rules' && c.action === 'remove'), false);
  assert.ok(changes.some(c => c.key === 'suffix:shared.test' && c.action === 'update'));
});

test('merge rejects duplicate endpoints, dangling targets, and size overflow atomically', () => {
  assert.throws(() => mergeConfigs(current, duplicateEndpointImport), /相同|already/);
  assert.throws(() => mergeConfigs(current, danglingRuleImport));
  const full = {...current, rules:Array.from({length:500}, (_,i) =>
    ({kind:'suffix', host:`h${i}.test`, target:'direct', enabled:true}))};
  assert.throws(() => mergeConfigs(full, newRuleImport));
});
```

Also test replace-style `configDiff(current, imported)` emits removals, schema-less old backups normalize, and inputs remain unmodified via `assert.deepEqual` snapshots.

- [ ] **Step 2: Run the new unit test and confirm module absence**

Run: `node --test tests/backup.test.js`
Expected: FAIL with `ERR_MODULE_NOT_FOUND` for `extension/backup.js`.

- [ ] **Step 3: Implement deterministic merge**

Use normalized clones and a generic local merger keyed by profile ID or `ruleKey`:

```js
function mergeEntries(current, imported, key) {
  const result = current.map(item => ({...item}));
  const positions = new Map(result.map((item,index) => [key(item),index]));
  for (const item of imported) {
    const index = positions.get(key(item));
    if (index === undefined) {
      positions.set(key(item), result.length);
      result.push({...item});
    } else result[index] = {...item};
  }
  return result;
}
```

`mergeConfigs()` uses that helper, unions `ignored`, takes imported `fallback/preferred/timeoutSeconds`, and returns `normalize()` on the final object. This final validation is the conflict/error path; do not catch and partially accept invalid merges.

- [ ] **Step 4: Implement final-state diff**

Compare normalized configurations, not raw files. Build before/after maps for profiles (`id`), rules (`ruleKey`), and ignored domains (identity). Use `JSON.stringify()` for add/update/remove comparisons. Compare `fallback`, `preferred`, and `timeoutSeconds` as `settings` records with the field name as `key`. Return concrete records; never return HTML or pre-translated strings.

- [ ] **Step 5: Verify pure backup behavior**

Run: `node --test tests/backup.test.js tests/model.test.js`
Expected: all PASS, including conflict, overflow, old backup, order, and input-immutability cases.

---

### Task 4: Bulk Rule Operations and Import Preview UI

**Files:**
- Modify: `extension/options.html:36-52,70-112`
- Modify: `extension/options.js:30-179,258-352`
- Modify: `extension/options.css`
- Modify: `extension/options-messages.js`
- Test: `tests/browser.cjs`
- Test: `tests/languages.test.js`

**Interfaces:**
- Consumes: `mergeConfigs()`, `configDiff()`, and `ruleKey()` from Task 3/Task 1.
- Produces: selected-rule `Set<string>` UI state; import draft `{data,revision,mode}`; export object with `schemaVersion:1`; one `save` per confirmed bulk/import operation.

- [ ] **Step 1: Add failing browser coverage for bulk operations**

Extend `tests/browser.cjs` after regex rules exist:

```js
await options.getByLabel('选择 exact.test').check();
await options.getByLabel('选择 example.test').check();
await options.click('#disableSelectedRules');
const disabled = await worker.evaluate(() => chrome.storage.local.get('config'));
assert.equal(disabled.config.data.rules.filter(r => !r.enabled).length, 2);
await options.selectOption('#bulkRuleTarget', 'direct');
await options.click('#applyBulkTarget');
const retargeted = await worker.evaluate(() => chrome.storage.local.get('config'));
assert.equal(retargeted.config.data.rules.filter(r => r.target === 'direct').length, 2);
```

Add select-visible behavior with a search query and a confirmed bulk delete. Assert one revision transition per operation by capturing `config.revision` before and after.

- [ ] **Step 2: Add failing browser coverage for preview, merge, conflicts, and stale revisions**

Use Playwright downloads and a second worker save to cover:

```js
const before = await worker.evaluate(() => chrome.storage.local.get('config'));
await options.setInputFiles('#importFile', mergeFixturePath);
await options.locator('#importPreview[open]').waitFor();
await options.locator('#importMerge').check();
await options.locator('#importChanges').filter({hasText:'新增'}).waitFor();
const backupDownload = options.waitForEvent('download');
await options.click('#applyImport');
assert.equal((await backupDownload).suggestedFilename(), 'localswitch-before-import.json');
```

For staleness, open the preview, perform a valid `save` from the worker with the old configuration's current revision, then click `#applyImport`; assert `#notice` contains the localized stale message and the newer rule remains. For an invalid merge, assert `#applyImport` is disabled and the original stored revision is unchanged. For zero changes, assert the same disabled state.

- [ ] **Step 3: Run browser tests to establish the expected UI failures**

Run: `npm run test:browser`
Expected: FAIL on missing selection/import-preview controls, not on fixture setup.

- [ ] **Step 4: Implement bulk selection and operations**

Import `ruleKey`, maintain `const selectedRules = new Set()`, prune missing keys on every render, and key checkboxes by `kind:host`. Track visible rules during `renderRules()` so `#selectVisibleRules` checks only filtered entries while hidden selections remain counted.

Implement each operation through one `save()` call:

```js
function changeSelected(change) {
  return save(cfg => {
    for (const rule of cfg.rules) if (selectedRules.has(ruleKey(rule))) change(rule, cfg);
  });
}
$('enableSelectedRules').onclick = () => changeSelected(rule => { rule.enabled = true; });
$('disableSelectedRules').onclick = () => changeSelected(rule => { rule.enabled = false; });
$('applyBulkTarget').onclick = () => {
  const target = $('bulkRuleTarget').value;
  return changeSelected(rule => { rule.target = target; });
};
```

Bulk delete filters selected keys and uses the existing confirmation pattern with the selected count. Populate the target select through existing `targets()`. Add four-language labels for select, selected count, enable, disable, apply target, delete, and delete confirmation.

- [ ] **Step 5: Implement import preview and backup download**

Replace the immediate `confirm()` import path with a dialog containing replace/merge radios, `#importChanges`, `#importError`, cancel, and apply controls. Compute:

```js
const next = importDraft.mode === 'merge'
  ? mergeConfigs(state.cfg, importDraft.data)
  : normalize(importDraft.data);
const changes = configDiff(state.cfg, next);
```

Render changes with `element()`/`textContent`, grouping action counts and showing each record's section, action, and key. Disable apply for zero changes or merge validation errors. Pause automatic reads while either dialog is open:

```js
if (type === 'read' && ($('editor').open || $('importPreview').open)) return false;
```

On apply, capture `revision`, close the dialog, download `{schemaVersion:1,...state.cfg}` as `localswitch-before-import.json`, then call `run('save',{data:next,revision})`. Normal export uses `{schemaVersion:1,...state.cfg}` and retains `localswitch-config.json`. Close/Escape triggers a fresh read and clears the draft.

Add full zh/en/ja/ko rows for the dialog title, replace, merge, change counts, add/update/remove, no changes, merge conflict, apply, cancel, and pre-import backup notice.

- [ ] **Step 6: Verify options flows**

Run: `npm run test:browser && node --test tests/backup.test.js tests/languages.test.js`
Expected: PASS for bulk operations, replace/merge previews, backup downloads, invalid merges, zero changes, stale revisions, existing import/export, and all previous routing behavior.

---

### Task 5: PAC Pattern Precompilation

**Files:**
- Modify: `extension/model.js:121-168`
- Test: `tests/model.test.js`

**Interfaces:**
- Consumes: existing `proxyConfig(input,'auto')` PAC string and `patternFor(rule)`.
- Produces: identical routing results with regex construction performed during PAC script initialization rather than per `FindProxyForURL()` call.

- [ ] **Step 1: Write a constructor-count regression test**

Add a test that builds a configuration with 50 regex/wildcard rules followed by suffix rules and executes the PAC with an instrumented constructor:

```js
let constructions = 0;
class CountingRegExp extends RegExp {
  constructor(...args) { super(...args); constructions++; }
}
const data = proxyConfig(rulesConfig, 'auto').pacScript.data;
const context = {Date, RegExp:CountingRegExp};
vm.runInNewContext(data, context);
const afterInitialization = constructions;
assert.equal(afterInitialization, 50);
for (let i=0;i<100;i++) context.FindProxyForURL('', 'miss.invalid');
assert.equal(constructions, afterInitialization);
assert.equal(context.FindProxyForURL('', 'api1.test'), 'PROXY 127.0.0.1:7890');
```

Keep existing exact/suffix/regex/wildcard/order tests unchanged to catch behavior drift.

- [ ] **Step 2: Confirm the current PAC constructs during requests**

Run: `node --test tests/model.test.js`
Expected: the new test FAILS because constructions increase during the 100 lookups.

- [ ] **Step 3: Initialize compiled patterns before the request loop**

In the general PAC template, retain the serialized rule table and add an initialization loop before `FindProxyForURL` uses it:

```js
var rules = ${JSON.stringify(table)};
for (var k = 0; k < rules.length; k++) {
  if (rules[k][1] === 2) rules[k][0] = new RegExp(rules[k][0], "i");
}
```

Replace request-time `new RegExp(r[0], "i").test(host)` with `r[0].test(host)`. Do not alter the earlier byte-compatible exact/suffix-only return branch or `TEMP_PREFIX` handling.

- [ ] **Step 4: Verify PAC correctness and construction bound**

Run: `node --test tests/model.test.js tests/worker.test.js`
Expected: all PASS; constructor count remains fixed after initialization and worker readback tests remain valid.

---

### Task 6: Diagnostic Write Coalescing and Stress Coverage

**Files:**
- Modify: `extension/monitor.js:23-85,95-114,142-187,224-293`
- Test: `tests/monitor.test.js`

**Interfaces:**
- Consumes: existing `serial(task)`, `aggregate()`, `overdue()`, session storage, and badge APIs.
- Produces: `publish(tabId,rows)` as a coalescing scheduler; `flush(tabId)` and `flushAll()` internal helpers; unchanged public `snapshot/configure/updatePreferences` signatures.

- [ ] **Step 1: Add deterministic write-count and cancellation tests**

Extend the storage test helper to count `set` calls. Emit 20 failures for unique paths on one tab before calling `snapshot(2)`, then assert one failure-publishing write rather than 20 and a final count of 20. The assertion should isolate monitor writes from setup writes:

```js
const writesBefore = session.setCalls.length;
for (let i=0;i<20;i++) fail({...req,requestId:`r${i}`,url:`https://cdn.test/a${i}.js`});
const state = await snapshot(2);
assert.equal(state.rows[0].count, 20);
assert.equal(session.setCalls.length - writesBefore, 1);
```

Add a test that emits a failure, immediately calls `configure(false)`, advances mock timers past 40ms, and asserts `session.data` is empty and the badge is blank. Add another that queues rows, calls `updatePreferences()` with a covering rule, and verifies `snapshot()` and badge clear without waiting 40ms.

- [ ] **Step 2: Add capacity and malformed-event stress tests**

Use synthetic events to pin:

```js
for (let i=0;i<4100;i++) start({...req,requestId:`burst-${i}`,tabId:2,url:`https://h${i%40}.test/x`});
const state = await snapshot(2);
assert.ok(state.rows.length <= 32);
for (const row of state.rows) assert.ok(row.items.length <= 5);
```

Also complete 4,100 requests so pending capacity is released, repeat request IDs out of order, and assert no stale failure appears after a newer main-frame reset. The public snapshot must remain bounded and no event may produce an unhandled rejection.

- [ ] **Step 3: Run monitor tests and establish current write amplification**

Run: `node --test tests/monitor.test.js`
Expected: new write-count test FAILS with more than one set; cancellation/capacity results document any additional failures before editing implementation.

- [ ] **Step 4: Implement per-tab pending writes and explicit flushes**

Add `const writes = new Map()` and split the original storage/badge body into `writeNow(tabId,rows)`. Use this scheduler shape:

```js
function publish(tabId, rows) {
  const previous = writes.get(tabId);
  if (previous) clearTimeout(previous.timer);
  const entry = {rows, timer:undefined};
  entry.timer = setTimeout(() => { serial(() => flush(tabId)); }, 40);
  writes.set(tabId, entry);
}
async function flush(tabId) {
  const entry = writes.get(tabId);
  if (!entry) return;
  clearTimeout(entry.timer);
  writes.delete(tabId);
  await writeNow(tabId, entry.rows);
}
```

`failuresFor()` returns `writes.get(tabId)?.rows` before reading session storage. `writeNow()` computes `overdue(tabId)` at execution time. `snapshot()` awaits `flush(tabId)` inside its existing serial task before reading rows. `flushAll()` flushes each key sequentially inside the caller's existing serial task; it must not call `serial()` recursively.

- [ ] **Step 5: Integrate cleanup and preference barriers**

`clearAll()` clears all write timers and the map before removing diagnostic keys. `reset()` replaces any queued rows with an empty list and flushes when immediate cleanup is required. `changeElements()` flushes before scanning session records and after rewriting them. `updatePreferences()` flushes existing rows before changing rules/ignores, includes pending-write tab IDs in its tab set, and flushes after `checkDeadlines()` so saved rules remove badges immediately.

A timer callback that runs after `clearAll()` finds no entry and returns without storage or badge calls. No flush helper schedules itself through `serial()`; only timer/event entry points do, preventing deadlock.

- [ ] **Step 6: Verify all monitor lifecycle and stress cases**

Run: `node --test tests/monitor.test.js`
Expected: all existing timeout, resume, element, permission, late-error and coverage tests plus new coalescing/capacity tests PASS with no unhandled rejection.

---

### Task 7: Version, Four-Language Documentation, and Full Delivery Verification

**Files:**
- Modify: `extension/manifest.json`
- Modify: `README.md`, `README.en.md`, `README.ja.md`, `README.ko.md`
- Modify: `PRIVACY.md`
- Modify: affected screenshots only when regenerated through existing test preview flags

**Interfaces:**
- Consumes: all completed UI labels and behavior from Tasks 1–6.
- Produces: consistent 2.3.0 release-facing source documentation and final verification evidence.

- [ ] **Step 1: Update version and user documentation**

Set manifest version to `2.3.0`. In each README, update the displayed/install-check version and document direct-site addition, disabling a matched rule, 5/30/60-minute temporary rules, promotion/undo, bulk rule operations, and replace/merge preview with automatic pre-import download. Update `PRIVACY.md` to list 2.3.0, use December 22, 2026, and describe configurable temporary duration/promotion without claiming new data types or permissions.

- [ ] **Step 2: Run static and unit validation**

Run:

```bash
npm test
git diff --check
```

Expected: all unit tests PASS, all translation rows/placeholders match, and `git diff --check` prints no errors.

- [ ] **Step 3: Install the matching browser and run every standard suite**

Run:

```bash
npx playwright install chromium
npm run test:browser
npm run test:diagnostics
npm run test:loading
npm run test:languages
```

Expected: every command exits 0 against the actual extension. If a test fails, fix the owning implementation/test and rerun both that suite and `npm test`; do not reduce the tested scenario.

- [ ] **Step 4: Exercise final user scenarios and inspect workspace artifacts**

Confirm from browser evidence that a user can route a host directly, disable its matched rule, promote a temporary rule, bulk-edit rules, preview/merge an import with a backup download, and recover from a stale import without data loss. If screenshots are regenerated with existing preview flags, read each resulting image for clipping and remove only newly generated artifacts that are not part of the deliverable.

Run:

```bash
git status --short
git diff --stat
```

Report changed files, test counts, browser-suite results, and any pre-existing worktree changes that were incorporated. Do not claim unrun scenarios as verified.
