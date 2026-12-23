import test from 'node:test';
import assert from 'node:assert/strict';
import {failureOf,aggregate,siteHost} from '../extension/diagnostics.js';

const req = {tabId:2,requestId:'x',type:'script',error:'net::ERR_CONNECTION_RESET',
  url:'https://name:secret@cdn.test/assets/main.js?token=private#fragment'};
test('redacts credentials, query, fragments and long path components',()=>{
  const f=failureOf(req);
  assert.equal(f.url,'https://cdn.test/assets/main.js');
  assert.doesNotMatch(JSON.stringify(f),/secret|private|fragment/);
  assert.ok(failureOf({...req,url:'https://cdn.test/'+ 'a'.repeat(50)}).url.endsWith('/…'));
  for (const error of ['net::ERR_ABORTED','net::ERR_BLOCKED_BY_CLIENT','net::ERR_CERT_DATE_INVALID','404']) {
    assert.equal(failureOf({...req,error}),null);
  }
  for (const raw of ['chrome://extensions','file:///etc/foo','http://127.0.0.2','http://localhost','http://[::1]','http://x.localhost.']) assert.equal(siteHost(raw),'');
  const rows=aggregate(aggregate([],f),f);
  assert.equal(rows[0].count,2);
  assert.equal(rows[0].items.length,1);
});
function event() {
  const listeners = new Set();
  return {addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),
    emit:(...args)=>[...listeners].forEach(fn=>fn(...args))};
}
async function tick(t,ms){
  for(let i=0;i<10;i++) await Promise.resolve();
  t.mock.timers.tick(ms);
  for(let i=0;i<10;i++) await Promise.resolve();
}
function storage(){
  const data={},setCalls=[];
  return {data,setCalls,async get(k){ return structuredClone(k==null?data:{[k]:data[k]}); },
    async set(patch){ setCalls.push(structuredClone(patch));Object.assign(data,structuredClone(patch)); },
    async remove(keys){ for (const key of [keys].flat()) delete data[key]; }};
}
test('optional grants, late errors, isolation, close, ignore and revocation',async()=>{
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  let allowed=false;
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>allowed},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event()}};
  const {snapshot,installMonitor,configure,updatePreferences,pendingSubmission}=await import('../extension/monitor.js');
  installMonitor();
  const start=r=>api.onBeforeRequest.emit(r);
  const fail=r=>{start(r);api.onErrorOccurred.emit(r);};
  assert.equal(await configure(true),false);
  allowed=true;
  chrome.permissions.onAdded.emit();
  fail(req);
  assert.deepEqual((await snapshot(2)).rows,[]);
  assert.equal(await configure(true),true);
  start({...req,type:'main_frame',requestId:'form',method:'POST'});
  await snapshot(2);
  assert.equal(pendingSubmission(2),true);
  assert.equal(pendingSubmission(3),false);
  api.onCompleted.emit({requestId:'form',tabId:2});
  await snapshot(2);
  assert.equal(pendingSubmission(2),false);
  fail(req);
  fail({...req,tabId:3});
  assert.equal((await snapshot(2)).rows[0].count,1);
  assert.equal(badges.get(2),'1');
  start(req);
  start({...req,type:'main_frame',requestId:'new'});
  api.onErrorOccurred.emit(req);
  assert.deepEqual((await snapshot(2)).rows,[]);
  assert.equal((await snapshot(3)).rows.length,1);
  chrome.tabs.onRemoved.emit(3);
  assert.deepEqual((await snapshot(3)).rows,[]);
  fail(req);
  await updatePreferences({ignored:['cdn.test']});
  assert.equal(badges.get(2),'');
  await updatePreferences({ignored:[]});
  fail(req);
  assert.equal((await snapshot(2)).rows.length,1);
  allowed=false;
  chrome.permissions.onRemoved.emit({permissions:['webRequest']});
  assert.deepEqual(await snapshot(2),{enabled:false,rows:[],timeoutSeconds:5,elements:false});
  assert.equal(badges.get(2),'');
  assert.deepEqual(session.data,{});
  assert.deepEqual(local.data,{});
});
test('slow requests are actionable before failure and disappear on headers, abort, navigation or disable',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event()}};
  const {snapshot,installMonitor,configure,updatePreferences}=await import('../extension/monitor.js?timeouts');
  installMonitor();
  await configure(true);
  const rows=async()=> (await snapshot(2)).rows;
  const start=async (event=req)=>{ api.onBeforeRequest.emit(event); await rows(); };
  const tick=async ms=>{ t.mock.timers.tick(ms); return rows(); };
  await start();
  assert.deepEqual(await tick(4999),[]);
  const late=await tick(1);
  assert.equal(late[0].waiting,1);
  assert.equal(late[0].count,0);
  assert.equal(badges.get(2),'1');
  assert.doesNotMatch(JSON.stringify(session.data),/private|secret|fragment/);
  api.onHeadersReceived.emit(req);
  assert.deepEqual(await rows(),[]);
  assert.equal(badges.get(2),'');
  assert.deepEqual(await tick(5000),[]);
  api.onCompleted.emit(req);
  await start();
  await tick(2000);
  await updatePreferences({ignored:[],timeoutSeconds:1});
  assert.equal((await rows())[0].waiting,1);
  api.onErrorOccurred.emit(req);
  const failed=await rows();
  assert.equal(failed[0].count,1);
  assert.equal(failed[0].waiting ?? 0,0);
  await start({...req,type:'main_frame',requestId:'next'});
  await start(req);
  assert.equal((await tick(1000))[0].waiting,2);
  api.onCompleted.emit(req);
  assert.equal((await rows())[0].waiting,1);
  api.onErrorOccurred.emit({...req,requestId:'next',error:'net::ERR_ABORTED'});
  assert.deepEqual(await rows(),[]);
  await start();
  await updatePreferences({ignored:['cdn.test'],timeoutSeconds:1});
  assert.deepEqual(await tick(1500),[]);
  await updatePreferences({ignored:[],timeoutSeconds:0});
  await start();
  assert.deepEqual(await tick(30000),[]);
  await updatePreferences({ignored:[],timeoutSeconds:1});
  await start();
  await tick(1500);
  chrome.tabs.onRemoved.emit(2);
  assert.deepEqual(await rows(),[]);
  await start();
  await configure(false);
  assert.deepEqual(await tick(5000),[]);
  assert.deepEqual(session.data,{});
});
test('resuming a worker restores outstanding warnings and clears them when a response arrives',async()=>{
  const local=storage(),session=storage(),badges=new Map();
  await local.set({monitoring:true,config:{data:{timeoutSeconds:2,ignored:[]}}});
  const slow={requestId:'pending',tabId:7,info:{host:'assets.test',url:'https://assets.test/a'},
    since:Date.now()-30000,slow:true,submission:false};
  await session.set({'slow:7':[slow]});
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event()}};
  const {installMonitor,snapshot}=await import('../extension/monitor.js?resumed');
  installMonitor();
  const state=await snapshot(7);
  assert.equal(state.timeoutSeconds,2);
  assert.equal(state.rows[0].waiting,1);
  api.onHeadersReceived.emit({requestId:'pending'});
  assert.deepEqual((await snapshot(7)).rows,[]);
  assert.deepEqual(session.data,{});
  assert.equal(badges.get(7),'');
});
test('page resources expose types and HTTP status without treating API responses as broken elements',async()=>{
  const {responseFailure}=await import('../extension/diagnostics.js');
  const image={...req,type:'image',statusCode:404};
  assert.equal(failureOf(req).resourceType,'script');
  for (const type of ['image','stylesheet','script','font','sub_frame','media','object']) {
    const item=responseFailure({...image,type});
    assert.equal(item.resourceType,type);
    assert.equal(item.status,404);
    assert.equal(item.url,'https://cdn.test/assets/main.js');
    assert.equal(item.code,'httpError');
  }
  for (const type of ['main_frame','xmlhttprequest','other','ping']) assert.equal(responseFailure({...image,type}),null);
  for (const statusCode of [200,204,304,0]) assert.equal(responseFailure({...image,statusCode}),null);
  assert.equal(responseFailure({...image,url:'http://127.0.0.1/secret'}),null);
});
test('network and element reports for the same resource merge in both orders',()=>{
  const dom={host:'cdn.test',url:'https://cdn.test/a',code:'elementError',resourceType:'image'};
  const http={...dom,code:'httpError',status:404};
  for (const pair of [[dom,http],[http,dom]]) {
    const rows=pair.reduce(aggregate,[]);
    assert.equal(rows.length,1);
    assert.equal(rows[0].count,1);
    assert.deepEqual(rows[0].items,[http]);
  }
});
test('resource channel rejects other extensions, stale documents, frame messages and untrusted input',async()=>{
  const {elementInfo}=await import('../extension/elements.js');
  globalThis.chrome.runtime={id:'demo'};
  const sender={id:'demo',tab:{id:3},frameId:0,documentId:'doc',documentLifecycle:'active',url:'https://host.test/'};
  const message={address:req.url,resourceType:'script'};
  assert.equal(elementInfo(message,sender).url,'https://cdn.test/assets/main.js');
  for (const changed of [{id:'other'},{tab:{id:3,incognito:true}},{frameId:4},{documentLifecycle:'cached'},{url:'chrome://extensions'}]) {
    assert.equal(elementInfo(message,{...sender,...changed}),null);
  }
  for (const changed of [{address:'file:///local'},{resourceType:'quick'},{address:'data:text/plain,abc'}]){
    assert.equal(elementInfo({...message,...changed},sender),null);
  }
});

test('explicit enabled rules suppress duplicate suggestions, remove stale badges, and leave unrelated domains alone',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event()}};
  const {installMonitor,configure,snapshot,updatePreferences}=await import('../extension/monitor.js?covered');
  installMonitor();
  await configure(true);
  const id='a'.repeat(36);
  const rule=(host,kind='suffix',enabled=true)=>({host,kind,enabled,target:id});
  const cfg={timeoutSeconds:1,ignored:[],fallback:'direct',profiles:[{id,name:'proxy',scheme:'http',host:'127.0.0.1',port:7890}],rules:[rule('wikipedia.org')]};
  const rows=async(tab=2)=>(await snapshot(tab)).rows.map(r=>r.host);
  const request=(host,tabId=2)=>({...req,url:'https://'+host+'/image.png',type:'image',tabId,requestId:host});
  const fail=(host,tabId)=>{const r=request(host,tabId);api.onBeforeRequest.emit(r);api.onErrorOccurred.emit(r);};
  await updatePreferences(cfg);
  const hosts=['thumb.wikimedia.org','upload.wikimedia.org','auth.wikimedia.org'];
  hosts.forEach(h=>fail(h));
  fail('upload.wikimedia.org',3);
  assert.deepEqual(await rows(),hosts);
  assert.equal(badges.get(2),'3');
  cfg.rules.push(rule('wikimedia.org'));
  await updatePreferences(cfg);
  assert.deepEqual(await rows(),[]);
  assert.equal(badges.get(2),'');
  assert.equal(badges.get(3),'');
  fail('en.wikipedia.org');
  fail('wikimedia.org');
  fail('x.thumb.wikimedia.org');
  const r=request('cdn.wikimedia.org');
  api.onBeforeRequest.emit(r);
  api.onCompleted.emit({...r,statusCode:404});
  api.onBeforeRequest.emit(request('slow.wikimedia.org'));
  await rows(); t.mock.timers.tick(1000);
  assert.deepEqual(await rows(),[]);
  cfg.rules.push(rule('one.test','exact'),rule('*.two.test','wildcard'),rule('^api[0-9]+\\.three\\.test$','regex'),rule('disabled.test','suffix',false));
  await updatePreferences(cfg,[{host:'temp.test',kind:'suffix',target:id,until:Date.now()+5000}]);
  for (const h of ['one.test','host.two.test','api12.three.test','cdn.temp.test']) fail(h);
  assert.deepEqual(await rows(),[]);
  const keep=['notwikimedia.org','sub.one.test','two.test','disabled.test'];
  keep.forEach(h=>fail(h));
  assert.deepEqual(await rows(),keep);
  t.mock.timers.tick(5001);
  fail('cdn.temp.test');
  assert.deepEqual(await rows(),[...keep,'cdn.temp.test']);
  await configure(false);
});


test('diagnostic bursts coalesce writes while preference and close barriers stay immediate',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event(),query:async()=>[]},
    scripting:{async getRegisteredContentScripts(){return[{id:'localswitch-elements'}];},async unregisterContentScripts(){}}};
  await local.set({monitoring:true,elements:true});
  const {snapshot,installMonitor,configure,updatePreferences}=await import('../extension/monitor.js?coalescing');
  installMonitor();
  await configure(true);
  assert.equal((await snapshot(2)).elements,true);
  const fail=r=>{api.onBeforeRequest.emit(r);api.onErrorOccurred.emit(r);};
  const before=session.setCalls.length;
  for(let i=0;i<20;i++) fail({...req,requestId:`r${i}`,url:`https://cdn.test/a${i}.js`});
  await tick(t,40);
  const state=await snapshot(2);
  assert.equal(state.rows[0].count,20);
  assert.ok(state.rows[0].items.length<=5);
  assert.equal(session.setCalls.length-before,1);
  assert.equal(badges.get(2),'1');
  await updatePreferences({rules:[{kind:'suffix',host:'cdn.test',target:'proxy',enabled:true}],ignored:[],timeoutSeconds:5});
  assert.deepEqual((await snapshot(2)).rows,[]);
  assert.equal(badges.get(2),'');
  await updatePreferences({rules:[],ignored:[],timeoutSeconds:5});
  api.onBeforeRequest.emit({...req,requestId:'slow-close',tabId:2});
  await tick(t,5000);
  assert.equal((await snapshot(2)).rows[0].waiting,1);
  api.onErrorOccurred.emit({...req,requestId:'slow-close',tabId:2});
  await tick(t,0);
  const beforeClose=session.setCalls.length;
  await configure(false);
  assert.equal(session.setCalls.length-beforeClose,0);
  await tick(t,100);
  assert.deepEqual(session.data,{});
  assert.equal(badges.get(2),'');
  const writesAfterClose=session.setCalls.length;
  await tick(t,1000);
  assert.equal(session.setCalls.length,writesAfterClose);
  assert.equal((await snapshot(2)).enabled,false);
});

test('request bursts stay bounded and stale events cannot restore cleared rows',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event(),query:async()=>[]}};
  const {snapshot,installMonitor,configure}=await import('../extension/monitor.js?capacity');
  installMonitor();
  await configure(true);
  const fail=r=>{api.onBeforeRequest.emit(r);api.onErrorOccurred.emit(r);};
  for(let i=0;i<40;i++) fail({...req,requestId:`fail-${i}`,url:`https://h${i}.test/x`});
  let state=await snapshot(2);
  assert.equal(state.rows.length,32);
  for(const row of state.rows) assert.ok(row.items.length<=5);
  api.onBeforeRequest.emit({...req,type:'main_frame',method:'GET',requestId:'reset',tabId:2});
  for(let i=0;i<4100;i++) api.onBeforeRequest.emit({...req,requestId:`burst-${i}`,tabId:2,url:`https://h${i%40}.test/x`});
  for(let i=4099;i>=0;i--) api.onCompleted.emit({requestId:`burst-${i}`,tabId:2,statusCode:200});
  api.onErrorOccurred.emit({...req,requestId:'burst-20',tabId:2});
  api.onBeforeRequest.emit({...req,requestId:'repeat',tabId:2});
  api.onCompleted.emit({requestId:'repeat',tabId:2,statusCode:200});
  api.onErrorOccurred.emit({...req,requestId:'repeat',tabId:2});
  assert.deepEqual((await snapshot(2)).rows,[]);
  api.onBeforeRequest.emit({...req,requestId:'after-cap',tabId:2});
  await tick(t,5000);
  state=await snapshot(2);
  assert.equal(state.rows.length,1);
  assert.equal(state.rows[0].waiting,1);
  api.onBeforeRequest.emit({...req,type:'main_frame',method:'GET',requestId:'new-document',tabId:2});
  api.onErrorOccurred.emit({...req,requestId:'after-cap',tabId:2});
  assert.deepEqual((await snapshot(2)).rows,[]);
  await configure(false);
});


test('closing during a deferred session read cannot republish stale rows',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100000});
  const local=storage(),session=storage(),badges=new Map();
  const api={onBeforeRequest:event(),onHeadersReceived:event(),onCompleted:event(),onErrorOccurred:event()};
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>true},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event(),query:async()=>[]},
    scripting:{async getRegisteredContentScripts(){return[{id:'localswitch-elements'}];},async unregisterContentScripts(){}}};
  await local.set({monitoring:true,elements:true});
  const {installMonitor,configure}=await import('../extension/monitor.js?close-read-race');
  installMonitor();
  await configure(true);
  const originalGet=session.get.bind(session);
  let release;
  session.get=key=>new Promise(resolve=>{
    release=()=>{ session.get=originalGet;resolve(originalGet(key)); };
  });
  api.onBeforeRequest.emit(req);
  api.onErrorOccurred.emit(req);
  for(let i=0;i<20&&!release;i++) await Promise.resolve();
  assert.ok(release,'failure did not reach the deferred read');
  const beforeClose=session.setCalls.length;
  const stopping=configure(false);
  release();
  await stopping;
  assert.equal(session.setCalls.length-beforeClose,0);
  assert.deepEqual(session.data,{});
  assert.equal(badges.get(2) ?? '','');
  await tick(t,100);
  assert.equal(session.setCalls.length-beforeClose,0);
});
