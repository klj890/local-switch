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
  const api={onBeforeRequest:event(),onCompleted:event(),onErrorOccurred:event()};
  let allowed=false;
  globalThis.chrome={storage:{local,session},webRequest:api,
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>allowed},
    action:{async setBadgeBackgroundColor(){},async setBadgeText({tabId,text}){badges.set(tabId,text);}},
    tabs:{onUpdated:event(),onRemoved:event(),onReplaced:event()}};
  const {snapshot,installMonitor,configure,forgetIgnored,pendingSubmission}=await import('../extension/monitor.js');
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
  assert.equal(pendingSubmission(2),true);
  assert.equal(pendingSubmission(3),false);
  api.onCompleted.emit({requestId:'form'});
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
  await forgetIgnored(['cdn.test']);
  assert.equal(badges.get(2),'');
  fail(req);
  assert.equal((await snapshot(2)).rows.length,1);
  allowed=false;
  chrome.permissions.onRemoved.emit({permissions:['webRequest']});
  assert.deepEqual(await snapshot(2),{enabled:false,rows:[]});
  assert.equal(badges.get(2),'');
  assert.deepEqual(session.data,{});
  assert.deepEqual(local.data,{});
});
