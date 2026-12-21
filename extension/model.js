export const schemes = { http: 'PROXY', https: 'HTTPS', socks4: 'SOCKS', socks5: 'SOCKS5' };
export const emptyConfig = () => ({ profiles: [], rules: [], fallback: 'direct', ignored: [], preferred: '' });
export const address = p => (p.host === '::1' ? '[::1]' : p.host) + ':' + p.port;
export const description = p => p.scheme.toUpperCase() + ' · ' + address(p);
export const targetName = (cfg, id) => id === 'direct' ? '直接连接' : cfg.profiles.find(p => p.id === id)?.name;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

export function domain(value) {
  const host = value.trim().toLowerCase().replace(/\.$/, '');
  check(host.length <= 253 && host.split('.').every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    '请输入纯域名，例如 example.com。国际化域名请用 Punycode。');
  return host;
}

// Rebuild every record at the privilege boundary. Never accept proxy configs or scripts.
export function normalize(input) {
  check(Array.isArray(input.profiles) && input.profiles.length <= 32, '最多支持 32 个情景模式。');
  check(Array.isArray(input.rules) && input.rules.length <= 500, '最多支持 500 条规则。');
  const ids = new Set(['direct']);
  const names = new Set(['自动切换', '直接连接', '未接管']);
  const endpoints = new Set();
  const profiles = input.profiles.map(({id, name, scheme, host, port}) => {
    check(typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id) && !ids.has(id), '情景模式编号无效。');
    name = name.trim();
    check(name.length && name.length <= 32 && !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
      && !names.has(name), '名称为空、重复或包含无效字符。');
    check(typeof scheme === 'string' && Object.hasOwn(schemes, scheme), '代理协议无效。');
    check(host === '127.0.0.1' || host === '::1', '只允许本机回环地址。');
    check(Number.isInteger(port) && port > 0 && port <= 65535, '端口范围为 1–65535。');
    const key = scheme + host + ':' + port;
    check(!endpoints.has(key), '相同的代理已存在。');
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
    check(typeof enabled === 'boolean' && ids.has(r.target), '请选择有效的目标和启用状态。');
    let host = r.host.trim();
    if (kind === 'regex') {
      check(++regexCount <= 50, '最多支持 50 条域名正则。');
      validateRegex(host);
    } else if (kind === 'wildcard') {
      host = host.toLowerCase();
      check(/^[a-z0-9.*?-]{1,253}$/.test(host) && /[*?]/.test(host) && !host.includes('..')
        && (host.match(/\*/g) || []).length <= 2, '请输入含 * 或 ? 的域名通配符，最多两个 *。');
    } else {
      check(kind === 'exact' || kind === 'suffix', '匹配方式无效。');
      host = domain(host);
    }
    const key = kind + ':' + host;
    check(!seen.has(key), '相同规则已存在。');
    seen.add(key);
    return {host, kind, enabled, target:r.target};
  });
  check(ids.has(input.fallback), '未匹配时的目标无效。');
  const ignored = input.ignored ?? [];
  check(Array.isArray(ignored) && ignored.length <= 500, '忽略列表最多 500 项。');
  const preferred = profiles.some(p => p.id === input.preferred) ? input.preferred : profiles[0]?.id ?? '';
  return {profiles, rules, fallback:input.fallback, ignored:[...new Set(ignored.map(domain))], preferred};
}

// PAC runs on Chrome's network path. Keep patterns small and reject expensive
// constructs even if supplied in an imported file. No user text becomes code.
function validateRegex(pattern) {
  check(/^[\x20-\x7e]{1,160}$/.test(pattern), '正则限 1–160 个 ASCII 字符。');
  try { new RegExp(pattern, 'i'); } catch { throw new Error('正则表达式语法错误。'); }
  check(!/\\[1-9k]|\(\?(?!:)|\)[*+?{]/.test(pattern), '不支持反向引用、断言或重复组。');
  const simple = pattern.replace(/\\.|\[[^\]]*\]|\(\?:/g, '_');
  check((simple.match(/[+*?{]/g) || []).length <= 2 && (simple.match(/\|/g) || []).length <= 8
    && !/\{(?!\d{1,2}(?:,\d{0,2})?\})/.test(simple), '请简化正则，最多两个量词，显式次数最大 99。');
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
  check(kind === 'suffix' || kind === 'exact', '请选择域名匹配范围。');
  const cfg = normalize(input);
  check(cfg.profiles.some(p => p.id === target), '请先添加并选择一个本机代理。');
  const names = new Set(hosts.map(domain));
  check(names.size > 0, '请选择要添加的域名。');
  cfg.rules = [
    ...Array.from(names, host => ({kind, host, target, enabled:true})),
    ...cfg.rules.filter(r => r.kind !== kind || !names.has(r.host))
  ];
  return normalize(cfg);
}

export const TEMP_PREFIX = '// LocalSwitch temporary v2\n';
function makePAC(cfg, temps) {
  function route(id) {
    if (id === 'direct') return 'DIRECT';
    const p = cfg.profiles.find(profile => profile.id === id);
    check(p, '临时代理目标不存在。');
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
  const temporary = temps.map(t => {
    check(Number.isSafeInteger(t.until), '临时规则到期时间无效。');
    return [domain(t.host), t.until, route(t.target), t.kind === 'suffix'];
  });
  // Keep existing 2.0 PAC readback byte-identical when there are no temporaries.
  const temporaryMatch = temporary.length
    ? '(temporary[j][0] === host || (temporary[j][3] && host.slice(-temporary[j][0].length - 1) === "." + temporary[j][0]))'
    : 'temporary[j][0] === host';
  return (temporary.length ? TEMP_PREFIX : '') + `function FindProxyForURL(url, host) {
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
}

export function proxyConfig(input, mode, temps = []) {
  if (mode === 'off') return null;
  if (mode === 'direct') return {mode: 'direct'};
  const cfg = normalize(input);
  if (mode === 'auto') {
    return {mode: 'pac_script', pacScript: {mandatory: true, data: makePAC(cfg,temps)}};
  }
  const p = cfg.profiles.find(p => p.id === mode);
  check(p, '请先切换至其他模式，再删除当前模式。');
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
  if (value.mode === 'pac_script' && value.pacScript.mandatory &&
      value.pacScript.data === makePAC(normalize(cfg),temps)) return 'auto';
  return 'unknown';
}
