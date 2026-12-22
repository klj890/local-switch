// Uses a temporary browser profile, a synthetic origin and non-forwarding HTTP proxies.
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const {once} = require('node:events');
const servers = [];
async function fixture(host, label) {
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Connection', 'close');
    res.end(label);
  }).listen(0,host);
  await once(server,'listening');
  // Include preconnected sockets that have not sent an HTTP request yet.
  const sockets = new Set();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.stop = () => new Promise(resolve => {
    server.close(resolve);
    for (const socket of sockets) socket.destroy();
  });
  servers.push(server);
  return server;
}
async function main() {
  const dir = path.resolve(__dirname,'../extension');
  const direct = await fixture('127.0.0.1','direct');
  const proxy = await fixture('127.0.0.1','proxy');
  const v6 = await fixture('::1','ipv6');
  const ctx = await chromium.launchPersistentContext('',{
    channel:'chromium', headless:true, chromiumSandbox:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,
      '--host-resolver-rules=MAP *.test 127.0.0.1, EXCLUDE 127.0.0.1, EXCLUDE ::1, MAP * ~NOTFOUND']
  });
  try {
    ctx.setDefaultTimeout(5000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await worker.evaluate(()=>chrome.storage.local.set({language:'zh'}));
    const base = new URL('.',worker.url()).href;
    const errors = [], external = [];
    ctx.on('request',req=>{
      if (/^https?:/.test(req.url()) && !new URL(req.url()).hostname.endsWith('.test')) external.push(req.url());
    });
    ctx.on('page', p=>p.on('pageerror',err=>errors.push(err.message)));
    const options = await ctx.newPage();
    const popup = await ctx.newPage();
    const site = await ctx.newPage();
    await options.goto(base+'options.html');
    await popup.goto(base+'popup.html');
    const waitFor = async (page, selector, text) => {
      await page.waitForFunction(([q,t])=>document.querySelector(q)?.textContent===t,[selector,text]);
    };
    async function configAfter(revision) {
      return worker.evaluate(async previous=>{
        for(let i=0;i<100;i++) {
          const stored=(await chrome.storage.local.get('config')).config;
          if(stored && stored.revision!==previous) return stored;
          await new Promise(r=>setTimeout(r,10));
        }
        throw new Error('Configuration revision did not change');
      },revision);
    }
    async function openImport(data) {
      await options.setInputFiles('#importFile',{name:'import.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
      await options.locator('#importPreview[open]').waitFor();
    }
    async function save() {
      await options.click('button[type=submit]');
      await options.waitForFunction(()=>!document.querySelector('#editor').open || document.querySelector('#error').textContent);
      assert.equal(await options.innerText('#error'),'');
    }
    async function choose(name) {
      const global = name.startsWith('本机');
      if (global) {
        const sel=popup.locator('#proxy');
        const id=await sel.locator('option').filter({hasText:name}).first().getAttribute('value');
        if(await sel.inputValue()!==id) {
          await sel.selectOption(id);
          await popup.waitForFunction(id=>document.querySelector('#proxy').value===id,id);
          await worker.evaluate(async id=>{
            for (let i=0;i<100;i++) {
              if ((await chrome.storage.local.get('config')).config?.data?.preferred===id) return;
              await new Promise(r=>setTimeout(r,10));
            }
          },id);
        }
      }
      const target = global?'#global':name==='直接连接'?'#direct':'#auto';
      if (!await popup.isChecked(target)) await popup.locator(target).click();
      await waitFor(popup,'#status',global?'全局 · '+name:name);
      assert.equal(await popup.innerText('#notice'),'');
    }
    async function visit(host, expected) {
      await site.goto('http://'+host+':'+direct.address().port+'/'+crypto.randomUUID());
      assert.equal(await site.innerText('body'),expected);
    }
    async function profile(name, host, server) {
      await options.click('#addProfile');
      await options.fill('#name',name);
      await options.selectOption('#host',host);
      await options.fill('#port',String(server.address().port));
      await save();
    }
    await waitFor(popup,'#status','未接管 Chrome');
    await choose('自动切换');
    await visit('zero.test','direct');
    await popup.click('#release');
    await waitFor(popup,'#status','未接管 Chrome');
    await options.click('#addRule');
    await options.fill('#domain','https://invalid.test/path');
    await options.click('button[type=submit]');
    await options.locator('#error').filter({hasText:'纯域名'}).waitFor();
    await options.keyboard.press('Escape');
    await options.locator('#editor').waitFor({state:'hidden'});
    await profile('本机 HTTP','127.0.0.1',proxy);
    await profile('本机 IPv6','::1',v6);
    await options.click('#addRule');
    await options.fill('#domain','example.test');
    await save();
    for (const scheme of ['https','socks4','socks5','http']) {
      await options.getByRole('button',{name:'编辑 本机 HTTP'}).click();
      await options.selectOption('#scheme',scheme);
      await save();
      await popup.locator('#proxy option').filter({hasText:'本机 HTTP · '+scheme.toUpperCase()+' ·'}).waitFor({state:'attached'});
      await choose('本机 HTTP');
      const result = await worker.evaluate(()=>new Promise(r=>chrome.proxy.settings.get({incognito:false},r)));
      assert.equal(result.value.rules.singleProxy.scheme,scheme);
      await popup.click('#release');
      await waitFor(popup,'#status','未接管 Chrome');
    }
    console.log('PASS Chrome readback for HTTPS, SOCKS4, SOCKS5 and HTTP');
    await choose('直接连接');
    await visit('example.test','direct');
    console.log('PASS initial release, native form saves, direct');
    await choose('本机 HTTP');
    const privateContext = await ctx.browser().newContext();
    try {
      const privatePage = await privateContext.newPage();
      await privatePage.goto('http://isolated.test:'+direct.address().port+'/');
      assert.equal(await privatePage.innerText('body'),'direct');
      console.log('PASS separate private context did not inherit fixed proxy');
    } finally { await privateContext.close(); }
    await visit('www.example.test','proxy');
    await choose('本机 IPv6');
    await visit('other.test','ipv6');
    console.log('PASS fixed IPv4 and IPv6');
    await choose('自动切换');
    await visit('www.example.test','proxy');
    await visit('notexample.test','direct');
    await visit('example.test','proxy');
    console.log('PASS PAC exact, suffix, boundary and default');
    await options.selectOption('#fallback',{label:'本机 IPv6'});
    await waitFor(options,'#status','自动切换');
    await popup.locator('#summary').filter({hasText:'默认本机 IPv6'}).waitFor();
    await visit('other.test','ipv6');
    await options.selectOption('#fallback','direct');
    await popup.locator('#summary').filter({hasText:'默认直接连接'}).waitFor();
    if (process.env.PREVIEW) {
      await options.screenshot({fullPage:true,path:'options.png'});
      await popup.locator('body').screenshot({path:'popup.png'});
    }
    await options.click('#addRule');
    await options.fill('#domain','exact.test');
    await options.selectOption('#kind','exact');
    await options.selectOption('#target',{label:'本机 IPv6'});
    await save();
    await popup.locator('#summary').filter({hasText:'2 条规则'}).waitFor();
    await visit('exact.test','ipv6');
    await visit('www.exact.test','direct');
    await options.getByRole('button',{name:'上移 exact.test'}).click();
    await options.locator('#rules .item:first-child strong').filter({hasText:'exact.test'}).waitFor();
    await options.getByRole('button',{name:'删除 本机 IPv6'}).click();
    await options.locator('#notice').filter({hasText:'仍用于自动切换'}).waitFor();
    console.log('PASS exact-only UI, ordering and referenced profile guard');
    await options.click('#addRule');
    await options.selectOption('#kind','regex');
    await options.fill('#domain',String.raw`^api\d+\.test$`);
    await save();
    await popup.locator('#summary').filter({hasText:'3 条规则'}).waitFor();
    await visit('api31.test','proxy');
    await visit('api.test','direct');
    await options.fill('#testUrl','https://api31.test/path');
    await options.click('#testRule');
    await options.locator('#testResult').filter({hasText:'本机 HTTP'}).waitFor();
    const [download] = await Promise.all([options.waitForEvent('download'),options.click('#exportConfig')]);
    const exported = JSON.parse(require('node:fs').readFileSync(await download.path(),'utf8'));
    assert.equal(exported.schemaVersion,1);
    assert.equal(exported.rules.length,3);
    let revision=(await worker.evaluate(()=>chrome.storage.local.get('config'))).config.revision;
    await options.getByLabel('选择 exact.test').check();
    await options.getByLabel('选择 example.test').check();
    await options.click('#disableSelectedRules');
    let bulk=await configAfter(revision);
    revision=bulk.revision;
    assert.equal(bulk.data.rules.filter(r=>['example.test','exact.test'].includes(r.host)&&!r.enabled).length,2);
    await options.selectOption('#bulkRuleTarget','direct');
    await options.click('#applyBulkTarget');
    bulk=await configAfter(revision);
    revision=bulk.revision;
    assert.equal(bulk.data.rules.filter(r=>['example.test','exact.test'].includes(r.host)&&r.target==='direct').length,2);
    await options.click('#enableSelectedRules');
    bulk=await configAfter(revision);
    revision=bulk.revision;
    assert.equal(bulk.data.rules.filter(r=>['example.test','exact.test'].includes(r.host)&&r.enabled).length,2);
    await options.getByLabel('选择 exact.test').uncheck();
    await options.getByLabel('选择 example.test').uncheck();
    await options.fill('#ruleSearch','exact.test');
    await options.locator('#selectVisibleRules').check();
    options.once('dialog',dialog=>dialog.accept());
    await options.click('#deleteSelectedRules');
    bulk=await configAfter(revision);
    revision=bulk.revision;
    assert.equal(bulk.data.rules.some(r=>r.host==='exact.test'),false);
    assert.equal(bulk.data.rules.length,2);
    await options.fill('#ruleSearch','');
    console.log('PASS bulk disable, enable, direct target, filtered selection and delete');
    await options.getByLabel('启用 '+exported.rules[2].host).uncheck();
    await popup.locator('#summary').filter({hasText:'1 条规则'}).waitFor();
    await visit('api31.test','direct');
    await openImport(exported);
    const firstBackup=options.waitForEvent('download');
    await options.click('#applyImport');
    assert.equal((await firstBackup).suggestedFilename(),'localswitch-before-import.json');
    await popup.locator('#summary').filter({hasText:'3 条规则'}).waitFor();
    await visit('api31.test','proxy');
    console.log('PASS regex routing, rule toggle, matching, export/import');
    await proxy.stop();
    await assert.rejects(visit('fail.example.test','proxy'), /ERR_(PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|MANDATORY_PROXY_CONFIGURATION_FAILED)/);
    console.log('PASS live edits, IPv6 PAC and no direct fallback on proxy failure');
    let importState=await worker.evaluate(()=>chrome.storage.local.get('config'));
    const mergedData={...importState.config.data,
      rules:[...importState.config.data.rules,{kind:'suffix',host:'merged.test',target:importState.config.data.profiles[0].id,enabled:true}],
      timeoutSeconds:7};
    await openImport(mergedData);
    await options.locator('#importMerge').check();
    await options.locator('#importChanges').filter({hasText:'新增'}).waitFor();
    await options.locator('#importChanges').filter({hasText:'merged.test'}).waitFor();
    const backupPromise=options.waitForEvent('download');
    await options.click('#applyImport');
    const backup=await backupPromise;
    assert.equal(backup.suggestedFilename(),'localswitch-before-import.json');
    const backupData=JSON.parse(require('node:fs').readFileSync(await backup.path(),'utf8'));
    assert.equal(backupData.schemaVersion,1);
    assert.equal(backupData.rules.some(r=>r.host==='merged.test'),false);
    importState=await configAfter(importState.config.revision);
    assert.equal(importState.data.rules.some(r=>r.host==='merged.test'),true);
    assert.equal(importState.data.rules.some(r=>r.host==='exact.test'),true);
    assert.equal(importState.data.timeoutSeconds,7);
    console.log('PASS merge preview, new rule, retained rules and pre-import backup');
    const reversedRules=[...importState.data.rules].reverse();
    await openImport({...importState.data,rules:reversedRules});
    await options.locator('#importChanges').filter({hasText:'规则顺序'}).waitFor();
    assert.equal(await options.locator('#applyImport').isDisabled(),false);
    const orderBackup=options.waitForEvent('download');
    await options.click('#applyImport');
    await orderBackup;
    importState=await configAfter(importState.revision);
    assert.deepEqual(importState.data.rules.map(r=>r.host),reversedRules.map(r=>r.host));
    console.log('PASS order-only import is visible and restores first-match priority');
    await openImport({schemaVersion:1,...importState.data});
    assert.equal(await options.locator('#applyImport').isDisabled(),true);
    await options.click('#cancelImportPreview');
    await options.locator('#importPreview').waitFor({state:'hidden'});
    const conflict={id:'d'.repeat(36),name:'冲突代理',scheme:'http',host:'127.0.0.1',port:importState.data.profiles[0].port};
    await openImport({...importState.data,profiles:[conflict],rules:[],fallback:'direct',ignored:[],preferred:conflict.id});
    await options.locator('#importMerge').check();
    await options.locator('#importError').waitFor({state:'visible'});
    assert.equal(await options.locator('#applyImport').isDisabled(),true);
    await options.click('#cancelImportPreview');
    assert.equal((await worker.evaluate(()=>chrome.storage.local.get('config'))).config.revision,importState.revision);
    console.log('PASS zero-change and invalid-merge submissions are blocked');
    const staleData={...importState.data,rules:[...importState.data.rules,{kind:'suffix',host:'stale.test',target:'direct',enabled:true}]};
    await openImport(staleData);
    await popup.evaluate(async()=>{
      const current=(await chrome.storage.local.get('config')).config;
      const data=structuredClone(current.data);
      data.rules.push({kind:'suffix',host:'concurrent.test',target:'direct',enabled:true});
      const reply=await chrome.runtime.sendMessage({type:'save',revision:current.revision,data});
      if(reply.error) throw new Error(reply.error);
    });
    const staleBackup=options.waitForEvent('download');
    await options.click('#applyImport');
    await staleBackup;
    await options.locator('#notice').filter({hasText:'其他页面'}).waitFor();
    const concurrent=await options.evaluate(()=>chrome.storage.local.get('config'));
    assert.equal(concurrent.config.data.rules.some(r=>r.host==='concurrent.test'),true);
    assert.equal(concurrent.config.data.rules.some(r=>r.host==='stale.test'),false);
    console.log('PASS stale import cannot overwrite a newer configuration');
    await popup.click('#release');
    await waitFor(popup,'#status','未接管 Chrome');
    await options.reload();
    await options.locator('#profiles .item').first().waitFor();
    options.once('dialog', dialog=>dialog.accept());
    await options.click('#erase');
    await options.locator('#profiles .empty').waitFor();
    assert.deepEqual(await worker.evaluate(()=>chrome.storage.local.get(null)),{});
    assert.deepEqual(errors,[]);
    assert.deepEqual(external,[]);
    console.log('PASS release, reload, erase, no unexpected page requests');
  } catch(e) {
    for (const p of ctx.pages().filter(p=>p.url().startsWith('chrome-extension:'))) console.log((await p.innerText('body')).slice(0,380));
    throw e;
  } finally { await ctx.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>servers.forEach(server=>{ if (server.listening) server.stop(); }));
