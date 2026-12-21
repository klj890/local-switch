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
function storage(){
  const data={};
  return {data,async get(k){ return structuredClone(k==null?data:{[k]:data[k]}); },
    async set(patch){ Object.assign(data,structuredClone(patch)); },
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
  api.onCompleted.emit({requestId:'form'});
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
  assert.deepEqual(await snapshot(2),{enabled:false,rows:[],timeoutSeconds:5});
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
