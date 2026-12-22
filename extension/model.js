import { t } from './i18n.js';
export const schemes = { http: 'PROXY', https: 'HTTPS', socks4: 'SOCKS', socks5: 'SOCKS5' };
export const DEFAULT_TIMEOUT = 5;
export const MAX_TIMEOUT = 25;
export const emptyConfig = () => ({ profiles: [], rules: [], fallback: 'direct', ignored: [], preferred: '', timeoutSeconds: DEFAULT_TIMEOUT });
export const address = p => (p.host === '::1' ? '[::1]' : p.host) + ':' + p.port;
export const description = p => p.scheme.toUpperCase() + ' · ' + address(p);
export const targetName = (cfg, id) => id === 'direct' ? t('directName') : cfg.profiles.find(p => p.id === id)?.name;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function domain(value) {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  check(host.length <= 253 && host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    t('badDomain'));
  return host;
}

export const ruleKey = rule => rule.kind + ':' + rule.host;

// Rebuild every record at the privilege boundary. Never accept proxy configs or scripts.
export function normalize(input) {
  check(Array.isArray(input.profiles) && input.profiles.length <= 32, t('maxProfiles'));
  check(Array.isArray(input.rules) && input.rules.length <= 500, t('maxRules'));
  const ids = new Set(['direct']);
  const names = new Set(['自动切换', '直接连接', '未接管']);
  const endpoints = new Set();
  const profiles = input.profiles.map(({id, name, scheme, host, port}) => {
    check(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) && !ids.has(id), t('invalidId'));
    name = name.trim();
    check(name.length && name.length <= 32 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
      && !names.has(name), t('invalidName'));
    check(typeof scheme === 'string' && Object.hasOwn(schemes, scheme), t('invalidProtocol'));
    check(host === '127.0.0.1' || host === '::1', t('loopbackOnly'));
    check(Number.isInteger(port) && port > 0 && port <= 65535, t('invalidPort'));
    const key = scheme + host + ':' + port;
    check(!endpoints.has(key), t('duplicateProxy'));
    endpoints.add(key);
    ids.add(id);
    names.add(name);
    return {id, name, scheme, host, port};
  });
  const seen = new Set();
  let regexCount = 0;
  const rules = input.rules.map(r => {
    const kind = r.kind ?? (typeof r.subdomains === 'boolean' ? r.subdomains ? 'suffix' : 'exact' : null);
    const enabled = r.enabled === undefined ? true : r.enabled;
    check(typeof enabled === 'boolean' && ids.has(r.target), t('invalidTarget'));
    let host = r.host.trim();
    if (kind === 'regex') {
      check(++regexCount <= 50, t('maxRegex'));
      validateRegex(host);
    } else if (kind === 'wildcard') {
      host = host.toLowerCase();
      check(/^[a-z0-9.*?-]{1,253}$/.test(host) && /[*?]/.test(host) && !host.includes('..')
        && (host.match(/\*/g) || []).length <= 2, t('invalidGlob'));
    } else {
      check(kind === 'exact' || kind === 'suffix', t('invalidKind'));
      host = domain(host);
    }
    const key = ruleKey({kind,host});
    check(!seen.has(key), t('duplicateRule'));
    seen.add(key);
    return {host, kind, enabled, target:r.target};
  });
  check(ids.has(input.fallback), t('badFallback'));
  const ignored = input.ignored ?? [];
  check(Array.isArray(ignored) && ignored.length <= 500, t('ignoreLimit'));
  const preferred = profiles.some(p => p.id === input.preferred) ? input.preferred : profiles[0]?.id ?? '';
  const {timeoutSeconds = DEFAULT_TIMEOUT} = input;
  check(Number.isInteger(timeoutSeconds) && timeoutSeconds >= 0 && timeoutSeconds <= MAX_TIMEOUT,
    t('invalidTimeout',MAX_TIMEOUT));
  return {profiles, rules, fallback:input.fallback, ignored:[...new Set(ignored.map(domain))], preferred, timeoutSeconds};
}

// PAC runs on Chrome's network path. Keep patterns small and reject expensive
// constructs even if supplied in an imported file. No user text becomes code.
function validateRegex(pattern) {
  check(/^[\x20-\x7e]{1,160}$/.test(pattern), t('regexLength'));
  try { new RegExp(pattern, 'i'); } catch { throw new Error(t('badRegex')); }
  check(!/\\[1-9k]|\(\?(?!:)|\)[*+?{]/.test(pattern), t('regexGroups'));
  const simple = pattern.replace(/\\.|\[[^\]]*\]|\(\?:/g, '_');
  check((simple.match(/[+*?{]/g) || []).length <= 2 && (simple.match(/\|/g) || []).length <= 8
    && !/\{(?!\d{1,2}(?:,\d{0,2})?\})/.test(simple), t('regexLimit'));
}

function patternFor(rule) {
  if (rule.kind === 'regex') return rule.host;
  if (rule.kind === 'wildcard') return '^' + rule.host.replace(/\./g,'\\.').replace(/\*/g,'.*').replace(/\?/g,'.') + '$';
  return null;
}

export function matchesHost(rule, host) {
  return host === rule.host || (rule.kind === 'suffix' && host.endsWith('.' + rule.host));
}

export function matchRule(cfg, name) {
  const host = name.toLowerCase().replace(/\.$/,'');
  return cfg.rules.findIndex(r => {
    if (!r.enabled) return false;
    const pattern = patternFor(r);
    return pattern ? new RegExp(pattern,'i').test(host)
      : matchesHost(r, host);
  });
}

export function addHosts(input, hosts, target, kind = 'suffix') {
  check(kind === 'suffix' || kind === 'exact', t('invalidScope'));
  const cfg = normalize(input);
  check(target === 'direct' || cfg.profiles.some(p => p.id === target), t('selectProxy'));
  const names = new Set(hosts.map(domain));
  check(names.size > 0, t('selectHosts'));
  cfg.rules = [
    ...Array.from(names, host => ({kind, host, target, enabled:true})),
    ...cfg.rules.filter(r => r.kind !== kind || !names.has(r.host))
  ];
  return normalize(cfg);
}

export const TEMP_PREFIX = '// LocalSwitch temporary v2\n';
function makePAC(cfg, temps, legacy = false) {
  function route(id) {
    if (id === 'direct') return 'DIRECT';
    const p = cfg.profiles.find(profile => profile.id === id);
    check(p, t('missingTemp'));
    return schemes[p.scheme] + ' ' + address(p);
  }
  // Keep a byte-identical PAC for existing v1 profiles. This also preserves
  // Chrome's control-state readback when updating an unpacked extension.
  if (!temps.length && cfg.rules.every(r=>r.enabled && ['exact','suffix'].includes(r.kind))) {
    const table = cfg.rules.map(r => [r.host, r.kind === 'suffix', route(r.target)]);
    return `function FindProxyForURL(url, host) {
  host = host.toLowerCase().replace(/\\.$/, "");
  var rules = ${JSON.stringify(table)};
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (host === r[0] || (r[1] && host.slice(-r[0].length - 1) === "." + r[0])) return r[2];
  }
  return ${JSON.stringify(route(cfg.fallback))};
}`;
  }
  const table = cfg.rules.filter(r=>r.enabled).map(r => [
    patternFor(r) || r.host, r.kind === 'suffix' ? 1 : r.kind === 'exact' ? 0 : 2, route(r.target)
  ]);
  const temporary = temps.map(temp => {
    check(Number.isSafeInteger(temp.until), t('invalidExpiry'));
    return [domain(temp.host), temp.until, route(temp.target), temp.kind === 'suffix'];
  });
  // Keep existing 2.0 PAC readback byte-identical when there are no temporaries.
  const temporaryMatch = temporary.length
    ? '(temporary[j][0] === host || (temporary[j][3] && host.slice(-temporary[j][0].length - 1) === "." + temporary[j][0]))'
    : 'temporary[j][0] === host';
  const previous = `function FindProxyForURL(url, host) {
  host = host.toLowerCase().replace(/\\.$/, "");
  var temporary = ${JSON.stringify(temporary)};
  for (var j = 0; j < temporary.length; j++) {
    if (${temporaryMatch} && Date.now() < temporary[j][1]) return temporary[j][2];
  }
  var rules = ${JSON.stringify(table)};
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (r[1] === 2 ? new RegExp(r[0], "i").test(host) :
        host === r[0] || (r[1] === 1 && host.slice(-r[0].length - 1) === "." + r[0])) return r[2];
  }
  return ${JSON.stringify(route(cfg.fallback))};
}`;
  const current = `var rules = ${JSON.stringify(table)};
for (var k = 0; k < rules.length; k++) {
  if (rules[k][1] === 2) rules[k][0] = new RegExp(rules[k][0], "i");
}
function FindProxyForURL(url, host) {
  host = host.toLowerCase().replace(/\\.$/, "");
  var temporary = ${JSON.stringify(temporary)};
  for (var j = 0; j < temporary.length; j++) {
    if (${temporaryMatch} && Date.now() < temporary[j][1]) return temporary[j][2];
  }
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (r[1] === 2 ? r[0].test(host) :
        host === r[0] || (r[1] === 1 && host.slice(-r[0].length - 1) === "." + r[0])) return r[2];
  }
  return ${JSON.stringify(route(cfg.fallback))};
}`;
  return (temporary.length ? TEMP_PREFIX : '') + (legacy ? previous : current);
}

export function proxyConfig(input, mode, temps = []) {
  if (mode === 'off') return null;
  if (mode === 'direct') return {mode: 'direct'};
  const cfg = normalize(input);
  if (mode === 'auto') {
    return {mode: 'pac_script', pacScript: {mandatory: true, data: makePAC(cfg,temps)}};
  }
  const p = cfg.profiles.find(p => p.id === mode);
  check(p, t('activeProfile'));
  return {mode: 'fixed_servers', rules: {singleProxy: {
    scheme: p.scheme, host: p.host, port: p.port
  }}};
}

export function activeMode(cfg, setting, temps = []) {
  if (setting.levelOfControl !== 'controlled_by_this_extension') return 'off';
  const value = setting.value;
  if (value.mode === 'direct') return 'direct';
  if (value.mode === 'fixed_servers') {
    const s = value.rules.singleProxy;
    return cfg.profiles.find(p => p.scheme === s?.scheme && p.port === s.port &&
      (p.host === s.host || (p.host === '::1' && s.host === '[::1]')))?.id ?? 'unknown';
  }
  if (value.mode === 'pac_script' && value.pacScript.mandatory) {
    const normalized = normalize(cfg);
    const data = value.pacScript.data;
    if (data === makePAC(normalized,temps) || data === makePAC(normalized,temps,true)) return 'auto';
  }
  return 'unknown';
}
