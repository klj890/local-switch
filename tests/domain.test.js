import assert from 'node:assert/strict';
import test from 'node:test';
import {suggestHosts} from '../extension/domain.js';

test('shortcut suggests the registrable domain, including multi-part suffixes',()=>{
  for (const [host,expected] of [
    ['www.anthropic.com','anthropic.com'],['api.eu.anthropic.com','anthropic.com'],
    ['anthropic.com','anthropic.com'],['www.example.co.uk','example.co.uk'],
    ['cdn.foo.com.cn','foo.com.cn'],['www.foo.xn--55qx5d.cn','foo.xn--55qx5d.cn'],
    ['static.a.user.github.io','user.github.io'],['team.github.io','team.github.io'],
    ['assets.tenant.pages.dev','tenant.pages.dev'],['www.ck','www.ck'],
    ['a.b.example.ck','b.example.ck'],['www.city.kawasaki.jp','city.kawasaki.jp']
  ]) assert.deepEqual(suggestHosts([host]),[expected],host);
});
test('keep IP addresses, single labels and unrecognized intranet suffixes intact',()=>{
  const hosts=['192.168.1.10','intranet','db.internal.corp','co.uk','github.io'];
  assert.deepEqual(suggestHosts(hosts),hosts);
});
test('merge related hosts only in main-domain mode and retain the originals for exact matching',()=>{
  const hosts=['www.anthropic.com','api.anthropic.com','files.foo.github.io','files.bar.github.io'];
  assert.deepEqual(suggestHosts(hosts),['anthropic.com','foo.github.io','bar.github.io']);
  assert.deepEqual(suggestHosts(hosts,false),hosts);
});
