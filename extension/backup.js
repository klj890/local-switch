import {normalize,ruleKey} from './model.js';

function mergeEntries(current, imported, key) {
  const result = current.map(item=>({...item}));
  const positions = new Map(result.map((item,index)=>[key(item),index]));
  for (const item of imported) {
    const index = positions.get(key(item));
    if (index === undefined) {
      positions.set(key(item),result.length);
      result.push({...item});
    } else result[index] = {...item};
  }
  return result;
}

export function mergeConfigs(current, imported) {
  const base = normalize(current);
  const next = normalize(imported);
  return normalize({
    profiles:mergeEntries(base.profiles,next.profiles,profile=>profile.id),
    rules:mergeEntries(base.rules,next.rules,ruleKey),
    fallback:next.fallback,
    ignored:[...new Set([...base.ignored,...next.ignored])],
    preferred:next.preferred,
    timeoutSeconds:next.timeoutSeconds
  });
}

function compare(changes, section, before, after, key) {
  const previous = new Map(before.map(item=>[key(item),item]));
  const following = new Map(after.map(item=>[key(item),item]));
  for (const item of after) {
    const name = key(item);
    const old = previous.get(name);
    const action = !previous.has(name) ? 'add'
      : JSON.stringify(old) !== JSON.stringify(item) ? 'update' : '';
    if (action) changes.push({section,action,key:name,before:old,after:item});
  }
  for (const item of before) {
    const name = key(item);
    if (!following.has(name)) changes.push({section,action:'remove',key:name,before:item,after:undefined});
  }
}

export function configDiff(current, next) {
  const before = normalize(current);
  const after = normalize(next);
  const changes = [];
  compare(changes,'profiles',before.profiles,after.profiles,profile=>profile.id);
  compare(changes,'rules',before.rules,after.rules,ruleKey);
  const beforeOrder = before.rules.map(ruleKey);
  const afterOrder = after.rules.map(ruleKey);
  const beforeKeys = new Set(beforeOrder);
  const afterKeys = new Set(afterOrder);
  const commonBefore = beforeOrder.filter(key=>afterKeys.has(key));
  const commonAfter = afterOrder.filter(key=>beforeKeys.has(key));
  if (JSON.stringify(commonBefore) !== JSON.stringify(commonAfter)) {
    changes.push({section:'rules',action:'update',key:'order',before:beforeOrder,after:afterOrder});
  }
  compare(changes,'ignored',before.ignored,after.ignored,host=>host);
  for (const key of ['fallback','preferred','timeoutSeconds']) {
    if (before[key] !== after[key]) changes.push({section:'settings',action:'update',key,before:before[key],after:after[key]});
  }
  return changes;
}
