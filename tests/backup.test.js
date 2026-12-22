import test from 'node:test';
import assert from 'node:assert/strict';
import {matchRule,ruleKey} from '../extension/model.js';
import {mergeConfigs,configDiff} from '../extension/backup.js';

const a='a'.repeat(36),b='b'.repeat(36),c='c'.repeat(36);
const profile=(id,name,port)=>({id,name,scheme:'http',host:'127.0.0.1',port});
const current={
  profiles:[profile(a,'本机 A',7890),profile(b,'本机 B',7891)],
  rules:[
    {kind:'suffix',host:'keep.test',target:'direct',enabled:true},
    {kind:'suffix',host:'shared.test',target:a,enabled:true}
  ],
  fallback:'direct',ignored:['keep-ignore.test'],preferred:a,timeoutSeconds:5
};
const imported={
  profiles:[profile(a,'导入 A',7890),profile(b,'本机 B',7891),profile(c,'导入 C',7892)],
  rules:[
    {kind:'suffix',host:'shared.test',target:b,enabled:false},
    {kind:'exact',host:'new.test',target:a,enabled:true}
  ],
  fallback:b,ignored:['new-ignore.test'],preferred:b,timeoutSeconds:9
};

test('merge preserves current-only entries, overwrites matching keys, and appends new entries',()=>{
  const before=structuredClone(current),incoming=structuredClone(imported);
  const merged=mergeConfigs(current,imported);
  assert.deepEqual(merged.profiles.map(p=>p.id),[a,b,c]);
  assert.equal(merged.profiles[0].name,'导入 A');
  assert.deepEqual(merged.rules.map(ruleKey),['suffix:keep.test','suffix:shared.test','exact:new.test']);
  assert.equal(merged.rules[1].target,b);
  assert.equal(merged.rules[1].enabled,false);
  assert.deepEqual(merged.ignored,['keep-ignore.test','new-ignore.test']);
  assert.equal(merged.fallback,b);
  assert.equal(merged.preferred,b);
  assert.equal(merged.timeoutSeconds,9);
  assert.deepEqual(current,before);
  assert.deepEqual(imported,incoming);
  const changes=configDiff(current,merged);
  assert.equal(changes.some(x=>x.section==='rules'&&x.action==='remove'),false);
  assert.ok(changes.some(x=>x.key==='suffix:shared.test'&&x.action==='update'));
  assert.ok(changes.some(x=>x.key==='exact:new.test'&&x.action==='add'));
  assert.ok(changes.some(x=>x.section==='profiles'&&x.key===c&&x.action==='add'));
  assert.ok(changes.every(x=>x.key!=='suffix:keep.test'));
});

test('diff reports order-only changes that alter the first matching rule',()=>{
  const direct={kind:'suffix',host:'example.test',target:'direct',enabled:true};
  const proxied={kind:'exact',host:'www.example.test',target:a,enabled:true};
  const ordered={...current,rules:[direct,proxied]};
  const reversed={...current,rules:[proxied,direct]};
  assert.equal(ordered.rules[matchRule(ordered,'www.example.test')].target,'direct');
  assert.equal(reversed.rules[matchRule(reversed,'www.example.test')].target,a);
  const changes=configDiff(ordered,reversed);
  assert.deepEqual(changes.map(c=>c.section+':'+c.action+':'+c.key),['rules:update:order']);
  assert.deepEqual(changes[0].before,['suffix:example.test','exact:www.example.test']);
  assert.deepEqual(changes[0].after,['exact:www.example.test','suffix:example.test']);
});

test('replace-style diff reports removals and scalar changes',()=>{
  const changes=configDiff(current,imported);
  assert.ok(changes.some(x=>x.section==='rules'&&x.key==='suffix:keep.test'&&x.action==='remove'));
  assert.ok(changes.some(x=>x.section==='ignored'&&x.key==='keep-ignore.test'&&x.action==='remove'));
  assert.ok(changes.some(x=>x.section==='ignored'&&x.key==='new-ignore.test'&&x.action==='add'));
  for(const [key,before,after] of [['fallback','direct',b],['preferred',a,b],['timeoutSeconds',5,9]]){
    assert.ok(changes.some(x=>x.section==='settings'&&x.key===key&&x.action==='update'&&x.before===before&&x.after===after),key);
  }
});

test('merge rejects duplicate endpoints and names without accepting partial output',()=>{
  const duplicateEndpoint={...imported,profiles:[...imported.profiles,profile('d'.repeat(36),'重复端点',7890)]};
  assert.throws(()=>mergeConfigs(current,duplicateEndpoint));
  const duplicateName={...imported,profiles:[...imported.profiles,profile('d'.repeat(36),'本机 B',7999)]};
  assert.throws(()=>mergeConfigs(current,duplicateName));
  const dangling={...imported,rules:[{kind:'suffix',host:'dangling.test',target:'e'.repeat(36),enabled:true}]};
  assert.throws(()=>mergeConfigs(current,dangling));
});

test('merge enforces proxy and rule count limits',()=>{
  const full={...current,rules:Array.from({length:500},(_,i)=>({kind:'suffix',host:`h${i}.test`,target:'direct',enabled:true}))};
  assert.throws(()=>mergeConfigs(full,{...imported,profiles:current.profiles,rules:[{kind:'suffix',host:'overflow.test',target:a,enabled:true}],fallback:'direct',preferred:a}));
  const profiles=Array.from({length:32},(_,i)=>profile(String(i).padStart(36,'0'),`代理 ${i}`,8000+i));
  assert.throws(()=>mergeConfigs({...current,profiles,preferred:profiles[0].id},
    {...imported,profiles:[profile(c,'第三十三个代理',9000)],rules:[],fallback:'direct',preferred:c}));
});

test('schema-versioned and legacy backups normalize to the same supported fields',()=>{
  const merged=mergeConfigs(current,{...imported,schemaVersion:1});
  assert.equal(Object.hasOwn(merged,'schemaVersion'),false);
  assert.deepEqual(configDiff(current,merged),configDiff(current,mergeConfigs(current,imported)));
});
