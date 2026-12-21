import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolveLanguage, useLanguage, t, languages} from '../extension/i18n.js';
import {messages as core} from '../extension/messages.js';
import {messages as popup} from '../extension/popup-messages.js';
import {messages as options} from '../extension/options-messages.js';
import {domain} from '../extension/model.js';
const load = name => readFileSync(new URL('../extension/'+name,import.meta.url),'utf8');

test('browser locale, overrides and fallback',()=>{
  for (const [code,expected] of [['zh-CN','zh'],['zh_TW','zh'],['en-US','en'],['ko-KR','ko'],['ja','ja'],['ru','en']]) {
    assert.equal(resolveLanguage('auto',code),expected);
    assert.equal(resolveLanguage('ja',code),'ja');
  }
  for (const [i,lang] of languages.entries()) {
    useLanguage(lang);
    assert.throws(()=>domain('not a domain'),{message:core.badDomain[i]});
    assert.ok(t('invalidTimeout',25).includes('25'));
  }
});
test('all translation rows include four languages and the same placeholders',()=>{
  for (const source of [core,popup,options]) {
    for(const [key,row] of Object.entries(source)) {
      assert.equal(row.length,4,key);
      const slots = s=>(s.match(/\{\d+\}/g)??[]).sort();
      for (const value of row) {
        assert.ok(value.trim(),key);
        assert.deepEqual(slots(value),slots(row[0]),key);
      }
    }
  }
  for(const [file,catalog] of Object.entries({popup,options,worker:{},model:{},common:{},monitor:{}})) {
    const keys = {...core,...catalog};
    for(const [,key] of load(file+'.js').matchAll(/\bt\('([^']+)'/g)) assert.ok(keys[key],key);
    if (['popup','options'].includes(file)) {
      for(const [,key] of load(file+'.html').matchAll(/data-i18n[-a-z]*="([^"]+)"/g)) assert.ok(keys[key],key);
    }
  }
  for(const [code] of load('diagnostics.js').matchAll(/ERR_[A-Z_]+/g)) assert.ok(popup[code],code);
});
test('manifest metadata, README links and local files are present in all four languages',()=>{
  const manifest=JSON.parse(load('manifest.json'));
  assert.equal(manifest.default_locale,'en');
  const docs=['README.md','README.en.md','README.ja.md','README.ko.md'];
  for (const lang of ['zh_CN','en','ja','ko']) {
    const catalog=JSON.parse(load('_locales/'+lang+'/messages.json'));
    for (const [,key] of JSON.stringify(manifest).matchAll(/__MSG_([a-zA-Z]+)__/g)) assert.ok(catalog[key]?.message);
  }
  for(const file of docs) {
    const md=load('../'+file);
    for(const linked of docs) assert.ok(md.includes(']('+linked+')'),file+' -> '+linked);
    for(const [,path] of md.matchAll(/\]\(([^)]+)\)/g)) {
      if (!path.includes('://') && !path.startsWith('#')) assert.ok(load('../'+path.split('#')[0]).length>0);
    }
  }
});
