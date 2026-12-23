import test from 'node:test';
import assert from 'node:assert/strict';

let listener, config, value, blocked, failSave, badReadback;
const calls = [];
const memory={};
const id = 'b'.repeat(36);
const data = {
  profiles:[{id, name:'示例', host:'127.0.0.1', port:7890, scheme:'http'}],
  rules:[{host:'example.test', subdomains:true, target:id}], fallback:'direct'
};
const getURL = path => 'chrome-extension://test/' + path;
const sender = {id: 'test', url: getURL('options.html')};
globalThis.chrome = {
  runtime: {id:'test',getURL,onMessage:{addListener(fn) { listener = fn; }}},
  permissions:{contains:async()=>false,onAdded:{addListener(){}},onRemoved:{addListener(){}}},
  tabs:{async get(){},async update(){},async reload(){},onUpdated:{addListener(){}},onRemoved:{addListener(){}},onReplaced:{addListener(){}}},
  storage: {session:{
    async get() { return structuredClone(memory); },
    async set(obj) { Object.assign(memory,structuredClone(obj)); },
    async remove(keys) { for (const k of [keys].flat()) delete memory[k]; }
  },local:{
    async get(key) { return key === "config" ? {config} : {}; },
    async set(record) {
      if (failSave) throw new Error('quota');
      config = record.config;
    },
    async remove() { config = undefined; }
  }},
  proxy:{settings:{
    get(_, done) {
      const levelOfControl = blocked || (value ? 'controlled_by_this_extension' : 'controllable_by_this_extension');
      done({levelOfControl, value:value ?? {mode:'system'}});
    },
    set(details,done) {
      calls.push(['set',details.scope]);
      value = badReadback ? {mode:'fixed_servers',rules:{}} : details.value;
      badReadback = false;
      done();
    },
    clear(details,done) {
      calls.push(['clear',details.scope]);
      value = undefined;
      done();
    }
  }}
};
await import('../extension/worker.js');
function send(type, params={}) {
  return new Promise(resolve=>listener({type,revision:config?.revision ?? '',...params},sender,resolve));
}
test.beforeEach(()=>{
  calls.length=0;
  for(const k of Object.keys(memory)) delete memory[k];
  config=value=blocked=undefined;
  failSave=badReadback=false;
});
test('no initial takeover, unauthorized messages ignored, stale edits rejected', async ()=>{
  assert.equal(listener({type:'release'}, {...sender,url:getURL('other.html')},()=>assert.fail()),false);
  assert.equal((await send('read')).data.active,'off');
  const [first,stale]=await Promise.all([send('save',{data}),send('save',{data})]);
  assert.ok(first.data.revision);
  assert.match(stale.error,/其他页面/);
  assert.deepEqual(calls,[]);
});
test('a failed storage write restores the active PAC',async()=>{
  await send('save',{data});
  await send('switch',{mode:'auto'});
  const original = structuredClone(value);
  failSave=true;
  const failed=await send('save',{data:{...data,fallback:id}});
  assert.equal(failed.error,'quota');
  assert.deepEqual(value,original);
  assert.equal(config.data.fallback,'direct');
  assert.equal(calls.length,3);
  assert.ok(calls.every(([,scope])=>scope==='regular_only'));
});
test('unexpected fixed server readback restores the prior mode',async()=>{
  await send('save',{data});
  await send('switch',{mode:'direct'});
  badReadback=true;
  assert.match((await send('switch',{mode:id})).error,/未应用/);
  assert.deepEqual(value,{mode:'direct'});
});
test('policy and competing extensions prevent takeover but allow releasing masked settings',async()=>{
  await send('save',{data});
  await send('switch',{mode:id});
  for (blocked of ['not_controllable','controlled_by_other_extensions']) {
    assert.ok((await send('switch',{mode:'direct'})).error);
    assert.equal((await send('release')).data.active,'off');
    assert.equal(value,undefined);
  }
  assert.deepEqual(calls.map(c=>c[0]),['set','clear','clear']);
});
test('corrupted local config cannot prevent clearing proxy and erasing data',async()=>{
  config={data:{}};
  value={mode:'direct'};
  assert.ok((await send('read')).error);
  assert.equal((await send('release',{erase:true})).data.active,'off');
  assert.equal(config,undefined);
  assert.equal(value,undefined);
});
test('bulk add takes priority, deduplicates and undo restores mode and rules',async()=>{
  await send('save',{data});
  await send('switch',{mode:'direct'});
  const next=await send('quick',{hosts:['a.test','b.test','a.test'],target:id});
  assert.equal(next.data.active,'auto');
  assert.equal(next.data.cfg.rules.length,3);
  assert.equal(next.data.canUndo,true);
  const restored=await send('undo');
  assert.equal(restored.data.active,'direct');
  assert.equal(restored.data.cfg.rules.length,1);
  assert.ok((await send('undo')).error);
});
test('temporary mode expires in PAC and is removed on session loss',async()=>{
  await send('save',{data});
  const {data:result}=await send('quick',{hosts:['temp.test'],target:id,temporary:true});
  assert.equal(result.temps.length,1);
  assert.doesNotMatch(JSON.stringify(config),/temp\.test/);
  const {runInNewContext}=await import('node:vm');
  const route=(now,name='temp.test')=>runInNewContext(value.pacScript.data+'\nFindProxyForURL("", name)',{name,Date:{now:()=>now}});
  assert.equal(route(Date.now(),'a.b.temp.test'),'PROXY 127.0.0.1:7890');
  assert.equal(route(Date.now(),'nottemp.test'),'DIRECT');
  assert.equal(route(result.temps[0].until,'a.b.temp.test'),'DIRECT');
  assert.equal(route(Date.now()),'PROXY 127.0.0.1:7890');
  assert.equal(route(result.temps[0].until),'DIRECT');
  delete memory.temporary;
  assert.equal((await send('read')).data.active,'auto');
  assert.doesNotMatch(value.pacScript.data,/temp\.test/);
});
test('formal direct quick rules work without a proxy profile',async()=>{
  await send('save',{data:{...data,profiles:[],rules:[],fallback:'direct'}});
  const result=await send('quick',{hosts:['direct-only.test'],target:'direct'});
  assert.equal(result.data.active,'auto');
  assert.equal(result.data.cfg.rules[0].target,'direct');
  assert.equal(result.data.cfg.rules[0].host,'direct-only.test');
  assert.ok((await send('quick',{hosts:['bad.test'],target:'direct',temporary:true})).error);
});
test('temporary durations are bounded and invalid input has no writes',async()=>{
  await send('save',{data});
  for (const minutes of [0,1,61,-5,1.5,'30',null,NaN]) {
    const callCount=calls.length;
    const before=JSON.stringify(memory);
    const result=await send('quick',{hosts:['bad.test'],target:id,temporary:true,minutes});
    assert.ok(result.error,String(minutes));
    assert.equal(calls.length,callCount,String(minutes));
    assert.equal(JSON.stringify(memory),before,String(minutes));
  }
  for (const minutes of [5,30,60]) {
    const started=Date.now();
    const result=await send('quick',{hosts:['temp.test'],target:id,temporary:true,minutes});
    assert.ok(result.data.temps[0].until>=started+minutes*60000);
    assert.ok(result.data.temps[0].until<=Date.now()+minutes*60000);
  }
  const promoted=await send('promoteTemp',{host:'temp.test'});
  assert.equal(promoted.data.temps.length,0);
  assert.equal(promoted.data.cfg.rules[0].host,'temp.test');
  assert.equal(promoted.data.cfg.rules[0].target,id);
  assert.equal(promoted.data.canUndo,true);
  const restored=await send('undo');
  assert.equal(restored.data.temps.length,1);
  assert.equal(restored.data.cfg.rules.some(r=>r.host==='temp.test'),false);
});
test('promotion enforces rule limits and rolls back storage failures',async()=>{
  const rules=Array.from({length:500},(_,i)=>({kind:'suffix',host:`h${i}.test`,target:'direct',enabled:true}));
  await send('save',{data:{...data,rules}});
  await send('quick',{hosts:['temp.test'],target:id,temporary:true,minutes:5});
  const full=await send('promoteTemp',{host:'temp.test'});
  assert.ok(full.error);
  assert.equal(full.data,undefined);
  let state=await send('read');
  assert.equal(state.data.temps.length,1);
  assert.equal(state.data.cfg.rules.length,500);
  assert.equal(state.data.cfg.rules.some(r=>r.host==='temp.test'),false);
  await send('save',{data:{...data,rules:rules.slice(1)}});
  const before=structuredClone(value);
  failSave=true;
  const failed=await send('promoteTemp',{host:'temp.test'});
  assert.match(failed.error,/quota/);
  failSave=false;
  state=await send('read');
  assert.equal(state.data.temps.length,1);
  assert.equal(state.data.cfg.rules.some(r=>r.host==='temp.test'),false);
  assert.deepEqual(value,before);
});
test('confirmation scope defaults to suffix, accepts exact and rejects unknown types before writes',async()=>{
  await send('save',{data});
  const quick={hosts:['site.test'],target:id};
  const invalid=await send('quick',{...quick,kind:'regex'});
  assert.ok(invalid.error);
  assert.deepEqual(calls,[]);
  const exact=await send('quick',{...quick,kind:'exact'});
  assert.equal(exact.data.cfg.rules[0].kind,'exact');
  await send('undo');
  const next=await send('quick',quick);
  assert.equal(next.data.cfg.rules[0].kind,'suffix');
});

function watchTab(t, tab) {
  const actions = [];
  t.mock.method(chrome.tabs, 'get', async()=>tab);
  t.mock.method(chrome.tabs, 'update', async(...args)=>{ actions.push(['update',...args]); });
  t.mock.method(chrome.tabs, 'reload', async(...args)=>{ actions.push(['reload',...args]); });
  return actions;
}
const pageUrl='https://host.test/new?token=test-only';
const ref={tabId:7,pageUrl};
const quick={...ref,hosts:['host.test'],target:id,reload:true};

test('pending navigation restarts the live target only after the proxy is saved',async t=>{
  const actions=watchTab(t,{active:true,status:'loading',url:'https://old.test/',pendingUrl:pageUrl});
  await send('save',{data});
  failSave=true;
  assert.ok((await send('quick',quick)).error);
  assert.deepEqual(actions,[]);
  failSave=false;
  assert.equal((await send('quick',quick)).data.active,'auto');
  assert.deepEqual(actions,[['update',7,{url:pageUrl}]]);
  assert.doesNotMatch(JSON.stringify([config,memory]),/test-only/);
});
test('never refresh another page, a background tab or a protected URL',async t=>{
  const tab={active:true,status:'loading',url:pageUrl,pendingUrl:'https://host.test/other'};
  const actions=watchTab(t,tab);
  await send('save',{data});
  assert.ok((await send('quick',quick)).data.warning);
  tab.pendingUrl=pageUrl;
  tab.active=false;
  assert.ok((await send('quick',quick)).data.warning);
  tab.active=true;
  for (const url of ['chrome://extensions/','https://user:pass@host.test/','file:///tmp/',undefined]) {
    tab.pendingUrl=url;
    assert.ok((await send('quick',{...quick,pageUrl:url})).data.warning);
  }
  assert.deepEqual(actions,[]);
});
test('switches refresh only a loading tab, global profile changes count, quick add also refreshes a complete page',async t=>{
  const tab={active:true,status:'complete',url:pageUrl};
  const actions=watchTab(t,tab);
  const second={...data.profiles[0],id:'c'.repeat(36),port:8090,name:'第二个代理'};
  await send('save',{data:{...data,profiles:[...data.profiles,second]}});
  await send('switch',{...ref,mode:'auto'});
  tab.status='loading';
  await send('prefer',{...ref,target:second.id});
  assert.deepEqual(actions,[]);
  await send('switch',{...ref,mode:id});
  await send('prefer',{...ref,target:second.id});
  assert.deepEqual(actions,[['reload',7,{bypassCache:true}],['reload',7,{bypassCache:true}]]);
  tab.status='complete';
  await send('quick',quick);
  assert.equal(actions.length,3);
});
test('an explicitly requested save reloads only the verified current page',async t=>{
  const tab={active:true,status:'complete',url:pageUrl};
  const actions=watchTab(t,tab);
  await send('save',{data});
  const next={...data,rules:[{...data.rules[0],enabled:false}]};
  const result=await send('save',{...ref,data:next,reload:true});
  assert.equal(result.error,undefined);
  assert.equal(result.data.cfg.rules[0].enabled,false);
  assert.deepEqual(actions,[['reload',7,{bypassCache:true}]]);
});
