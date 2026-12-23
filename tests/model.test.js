import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import vm from 'node:vm';
import {normalize, proxyConfig, activeMode, domain, addHosts, matchRule} from '../extension/model.js';

const id = 'a'.repeat(36);
const profile = {id, name: '本机代理', host:'127.0.0.1', scheme:'http', port:7890};
const rule = {host:'example.test', subdomains:true, target:id};
const cfg = {profiles:[profile], rules:[rule], fallback:'direct'};
const make = change => ({...cfg, profiles:[{...profile, ...change}]});
function pac(c) {
  const {pacScript} = proxyConfig(c, 'auto');
  assert.equal(pacScript.mandatory, true);
  assert.doesNotMatch(pacScript.data, /dnsResolve|myIpAddress|isResolvable|isInNet|; DIRECT/);
  return vm.runInNewContext(pacScript.data + '\nFindProxyForURL');
}
test('only two literal loopback addresses and integer ports', () => {
  for (const host of ['localhost','127.1','127.0.0.2','::ffff:127.0.0.1','[::1]','0.0.0.0','10.0.0.1','127.0.0.1@remote','example.com','127.0.0.1; DIRECT']) {
    for (const mode of ['auto',id]) assert.throws(() => proxyConfig(make({host}),mode));
  }
  for (const port of [0,-1,65536,443.5,'80',NaN,Infinity]) assert.throws(() => normalize(make({port})));
  for (const scheme of ['__proto__','toString','ftp','socks']) assert.throws(() => normalize(make({scheme})));
});
test('fixed proxy and PAC use the same local endpoint for each protocol', () => {
  for (const [scheme, word] of Object.entries({http:'PROXY',https:'HTTPS',socks4:'SOCKS',socks5:'SOCKS5'})) {
    const c = make({scheme,host:'::1'});
    const value = proxyConfig(c, id);
    assert.equal(activeMode(c, {levelOfControl:'controlled_by_this_extension',value}), id);
    assert.equal(pac(c)('', 'example.test'), word + ' [::1]:7890');
  }
});
test('exact and suffix boundaries, order and fallback', () => {
  const exact = {...rule,host:'www.example.test',subdomains:false,target:'direct'};
  const route = pac({...cfg,rules:[exact, rule]});
  for (const host of ['EXAMPLE.TEST.', 'a.www.example.test','sub.example.test']) assert.equal(route('',host),'PROXY 127.0.0.1:7890');
  for (const host of ['notexample.test','example.test.net','www.example.test']) assert.equal(route('',host),'DIRECT');
  assert.equal(pac({...cfg, fallback:id})('', 'unmatched.test'),'PROXY 127.0.0.1:7890');
});
test('reject malformed and injectable domains and dangling targets', () => {
  for (const input of ['bad..test','bad-.org','a";return "DIRECT','*.example.test','a/b','https://a','a:1','a'.repeat(64)]) assert.throws(() => domain(input));
  assert.throws(() => normalize({...cfg,profiles:[]}));
  assert.throws(() => normalize({...cfg,rules:[rule,rule]}));
  assert.throws(() => normalize({...cfg,fallback:'system'}));
  const custom = make({name:'";throw 123;//',password:'secret'});
  assert.doesNotMatch(JSON.stringify(normalize(custom)),/secret/);
  assert.doesNotMatch(proxyConfig(custom,'auto').pacScript.data,/throw 123/);
});
test('control is read from Chrome and a stale PAC is never shown as current', () => {
  const value = proxyConfig(cfg,'auto');
  assert.equal(activeMode(cfg,{value,levelOfControl:'controlled_by_other_extensions'}),'off');
  assert.equal(activeMode(cfg,{value,levelOfControl:'controlled_by_this_extension'}),'auto');
  assert.equal(activeMode(make({port:9999}),{value,levelOfControl:'controlled_by_this_extension'}),'unknown');
  assert.equal(proxyConfig(cfg,'off'),null);
  assert.deepEqual(proxyConfig(cfg,'direct'),{mode:'direct'});
});
test('legacy general PAC readback remains recognizable after precompilation upgrade',()=>{
  const legacy=`function FindProxyForURL(url, host) {
  host = host.toLowerCase().replace(/\\.$/, "");
  var temporary = [];
  for (var j = 0; j < temporary.length; j++) {
    if (temporary[j][0] === host && Date.now() < temporary[j][1]) return temporary[j][2];
  }
  var rules = [["^api\\\\d+\\\\.test$",2,"PROXY 127.0.0.1:7890"]];
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (r[1] === 2 ? new RegExp(r[0], "i").test(host) :
        host === r[0] || (r[1] === 1 && host.slice(-r[0].length - 1) === "." + r[0])) return r[2];
  }
  return "DIRECT";
}`;
  const value={mode:'pac_script',pacScript:{mandatory:true,data:legacy}};
  assert.equal(activeMode(cfg,{levelOfControl:'controlled_by_this_extension',value}),'unknown');
  const regexConfig={...cfg,rules:[{kind:'regex',host:String.raw`^api\d+\.test$`,target:id,enabled:true}]};
  assert.equal(activeMode(regexConfig,{levelOfControl:'controlled_by_this_extension',value}),'auto');
});

test('permissions and local-only runtime guardrails', () => {
  const dir = new URL('../extension/',import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL('manifest.json',dir)));
  assert.equal(manifest.manifest_version,3);
  assert.deepEqual(manifest.permissions,['proxy','storage','activeTab']);
  assert.deepEqual(manifest.optional_permissions,['webRequest','scripting']);
  assert.deepEqual(manifest.optional_host_permissions,['http://*/*','https://*/*','ws://*/*','wss://*/*']);
  for (const key of ['host_permissions','content_scripts','externally_connectable','web_accessible_resources','update_url']) assert.equal(manifest[key],undefined);
  assert.match(manifest.content_security_policy.extension_pages,/connect-src 'none'/);
  for (const file of readdirSync(dir).filter(f=>/\.(js|html|css)$/.test(f))) {
    const src = readFileSync(new URL(file,dir),'utf8');
    assert.doesNotMatch(src.replaceAll("'https://'",'').replaceAll('https://example.com/' ,'').replaceAll('http://*/*','').replaceAll('https://*/*',''),/https?:\/\/|\bfetch\s*\(|XMLHttpRequest|\bnew\s+WebSocket\s*\(|EventSource|sendBeacon|storage\.sync|\.innerHTML|\beval\s*\(|dnsResolve|myIpAddress|window\.open/);
  }
});
test('zero profiles and zero rules can activate automatic mode', () => {
  const c={profiles:[],rules:[],fallback:'direct'};
  assert.equal(pac(c)('', 'unmatched.test'),'DIRECT');
  assert.equal(activeMode(c,{levelOfControl:'controlled_by_this_extension',value:proxyConfig(c,'auto')}),'auto');
});
test('new rule syntax, case, disabled rules and migration', async () => {
  const {matchRule}=await import('../extension/model.js');
  const c=normalize({...cfg,rules:[
    {kind:'exact',host:'api1.test',target:'direct',enabled:false},
    {kind:'regex',host:'^api\\d+\\.test$',target:id},
    {kind:'wildcard',host:'*.cdn.test',target:id},
    rule
  ]});
  const route=pac(c);
  for(const [host,i] of [['API1.TEST.',1],['a.cdn.test',2],['cdn.test',-1],['api.test',-1],['sub.example.test',3]]){
    assert.equal(matchRule(c,host),i);
    assert.equal(route('',host), i<0?'DIRECT':'PROXY 127.0.0.1:7890');
  }
  for (const host of ['[','(?=a)','(a+)+','(a)\\1','a{9999999}','.*.*.*.*.*']) {
    assert.throws(()=>normalize({...cfg,rules:[{host,kind:'regex',target:id}]}));
  }
});

test('PAC precompiles every wildcard and regex once during initialization',()=>{
  const rules=[
    ...Array.from({length:25},(_,i)=>({kind:'regex',host:i===0?String.raw`^api\d+\.test$`:`^r${i}\\.test$`,target:id,enabled:true})),
    ...Array.from({length:25},(_,i)=>({kind:'wildcard',host:`*.w${i}.test`,target:id,enabled:true})),
    {kind:'suffix',host:'plain.test',target:'direct',enabled:true}
  ];
  let constructions=0;
  class CountingRegExp extends RegExp {
    constructor(...args){ super(...args); constructions++; }
  }
  const data=proxyConfig({...cfg,rules},'auto').pacScript.data;
  const context={Date,RegExp:CountingRegExp};
  vm.runInNewContext(data,context);
  const afterInitialization=constructions;
  assert.equal(afterInitialization,50);
  for(let i=0;i<100;i++) context.FindProxyForURL('','miss.invalid');
  assert.equal(constructions,afterInitialization);
  assert.equal(context.FindProxyForURL('','api1.test'),'PROXY 127.0.0.1:7890');
  assert.equal(context.FindProxyForURL('','x.w3.test'),'PROXY 127.0.0.1:7890');
  assert.equal(context.FindProxyForURL('','plain.test'),'DIRECT');
});

test('quick rules include descendants but never parents, siblings or lookalikes', () => {
  const next=addHosts({...cfg,rules:[]},['CDN.Example.test.','cdn.example.test','static.test'],id);
  assert.deepEqual(next.rules.map(r=>r.kind),['suffix','suffix']);
  const route=pac(next);
  for (const host of ['cdn.example.test','a.b.cdn.example.test','v2.static.test']) {
    assert.equal(route('',host),'PROXY 127.0.0.1:7890');
    assert.notEqual(matchRule(next,host),-1);
  }
  for (const host of ['example.test','api.example.test','notcdn.example.test','cdn.example.test.bad']) {
    assert.equal(route('',host),'DIRECT');
    assert.equal(matchRule(next,host),-1);
  }
});
test('formal quick rules accept direct while addHosts still validates the target', () => {
  const next = addHosts({...cfg, rules: []}, ['direct-only.test'], 'direct');
  assert.equal(next.rules[0].target, 'direct');
  assert.equal(pac(next)('', 'a.direct-only.test'), 'DIRECT');
  assert.throws(() => addHosts(cfg, ['bad-target.test'], 'missing'));
});

test('adding again promotes the suffix rule and preserves a separate manual exact rule', () => {
  const manual={kind:'exact',host:'example.test',target:'direct',enabled:true};
  const prior={...cfg,rules:[manual,{...manual,kind:'suffix',enabled:false}]};
  const next=addHosts(prior,['example.test'],id);
  assert.deepEqual(next.rules,[{...manual,kind:'suffix',target:id},manual]);
  assert.deepEqual(addHosts(next,['example.test'],id),next);
  assert.equal(pac(next)('','files.example.test'),'PROXY 127.0.0.1:7890');
});
test('old backups get a 5-second warning by default and the control accepts 0 for off',()=>{
  assert.equal(normalize(cfg).timeoutSeconds,5);
  for (const timeoutSeconds of [0,1,10,25]) {
    assert.equal(normalize({...cfg,timeoutSeconds}).timeoutSeconds,timeoutSeconds);
    assert.deepEqual(proxyConfig({...cfg,timeoutSeconds},'auto'),proxyConfig(cfg,'auto'));
  }
  for (const timeoutSeconds of [-1,1.5,26,'5',null]) assert.throws(()=>normalize({...cfg,timeoutSeconds}));
});
