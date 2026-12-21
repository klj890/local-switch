// Offline fixture. The granted variant changes ONLY the test copy's manifest.
// No user profile, real websites or forwarding proxy is used.
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const assert = require('node:assert/strict');
const fixture = process.env.GRANTED_FIXTURE === '1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'localswitch-diag-'));
const hits = [];
let loads = 0;
const proxy = http.createServer((req,res)=>{
  const host=new URL(req.url).hostname;
  hits.push(host);
  if (host==='page.test' || host==='www.example.com') {
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end('<script>window.recovered=1</script>');
    return;
  }
  res.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store'});
  res.end('window.recovered=(window.recovered||0)+1;');
});
let slowResponse;
const site = http.createServer((req,res)=>{
  if (req.url.startsWith('/delay.js')) {
    slowResponse = res;
    return;
  }
  if (req.url==='/slow-demo') {
    res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end('<script src="http://waiting.test:'+site.address().port+'/delay.js?token=hidden"></script>');
    return;
  }
  if(req.url==='/demo') loads++;
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end(req.url==='/demo' ? '<script src="http://cdn.test:'+port+'/script.js?token=private"></script><script src="http://api.test:'+port+'/v1/app.js"></script>' : 'home');
});
let port;
async function main() {
  const here = path.resolve(__dirname,'../extension');
  fs.cpSync(here,dir,{recursive:true});
  const file = path.join(dir,'manifest.json');
  const manifest=JSON.parse(fs.readFileSync(file));
  if (fixture) {
    manifest.permissions.push(...manifest.optional_permissions);
    manifest.host_permissions = manifest.optional_host_permissions;
    delete manifest.optional_permissions;
    delete manifest.optional_host_permissions;
    fs.writeFileSync(file,JSON.stringify(manifest));
  }
  const dead=http.createServer().listen(0,'127.0.0.1');
  await once(dead,'listening');
  port=dead.address().port;
  site.listen(0,'127.0.0.1');
  await once(site,'listening');
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  await new Promise(resolve=>dead.close(resolve));
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium', chromiumSandbox:true,headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,
      '--host-resolver-rules=MAP *.test 127.0.0.1, MAP *.example.com 127.0.0.1, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND']
  });
  const popup = await ctx.newPage();
  try {
    ctx.setDefaultTimeout(5000);
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await worker.evaluate(()=>chrome.storage.local.set({language:'zh'}));
    const root=new URL('.',worker.url()).href;
    const origin='http://page.test:'+site.address().port;
    const page=await ctx.newPage();
    await popup.setViewportSize({width:376,height:598});
    async function expectDialog(domains) {
      await popup.locator('#confirmAdd[open]').waitFor();
      assert.deepEqual((await popup.locator('#confirmHosts li').allTextContents()).sort(),domains.sort());
      assert.equal(await popup.inputValue('#confirmKind'),'suffix');
      assert.ok((await popup.innerText('#confirmTarget')).includes('127.0.0.1:'+proxy.address().port));
    }
    async function checkRoute(host, proxied) {
      const count=hits.filter(h=>h===host).length;
      await page.evaluate(url=>new Promise(resolve=>{
        const img=new Image();
        img.onload=img.onerror=()=>resolve();
        img.src=url;
      }), 'http://'+host+':'+site.address().port+'/'+crypto.randomUUID());
      assert.equal(hits.filter(h=>h===host).length-count,proxied ? 1 : 0,host);
    }
    await popup.goto(root+'popup.html');
    await popup.locator('#auto').check();
    await popup.locator('#status').filter({hasText:'自动切换'}).waitFor();
    await popup.evaluate(async port=>{
      const {data}=await chrome.runtime.sendMessage({type:'read'});
      data.cfg.profiles.push({id:crypto.randomUUID(),scheme:'http',name:'本机代理',host:'127.0.0.1',port});
      const result=await chrome.runtime.sendMessage({type:'save',revision:data.revision,data:data.cfg});
      if (result.error) throw Error(result.error);
    },proxy.address().port);
    await page.bringToFront();
    await page.goto(origin+'/demo');
    const session=()=>worker.evaluate(()=>chrome.storage.session.get(null));
    assert.doesNotMatch(JSON.stringify(await session()),/cdn.test|api.test/);
    console.log('PASS no records before opt-in');
    await popup.click('#monitor');
    await popup.waitForFunction(()=>!document.querySelector('#monitor').disabled);
    assert.equal(await popup.isChecked('#monitor'),true,await popup.innerText('#notice'));
    await page.bringToFront();
    await page.reload();
    await popup.reload();
    await popup.locator('#heading').filter({hasText:'2 个域名'}).waitFor();
    const records=await session();
    assert.doesNotMatch(JSON.stringify(records),/token|private/);
    const key=Object.keys(records).find(k=>k.startsWith('failures:'));
    const tabId=Number(key.split(':')[1]);
    const badge=()=>worker.evaluate(tabId=>chrome.action.getBadgeText({tabId}),tabId);
    assert.equal(await badge(),'2');
    assert.equal(await popup.innerText('#host'),'page.test');
    console.log('PASS two cross-origin failures, badge and URL redaction');
    if(process.env.PREVIEW) await popup.locator('body').screenshot({path:'failures.png'});
    const initialLoads=loads;
    await popup.click('#add');
    await expectDialog(['page.test']);
    if (process.env.PREVIEW) await popup.screenshot({path:'confirm.png'});
    await popup.selectOption('#confirmKind','exact');
    await popup.click('#cancelAdd');
    await popup.locator('#confirmAdd').waitFor({state:'hidden'});
    await popup.click('#batch');
    await expectDialog(['cdn.test','api.test']);
    await popup.keyboard.press('Escape');
    await popup.locator('#confirmAdd').waitFor({state:'hidden'});
    assert.equal((await worker.evaluate(()=>chrome.storage.local.get('config'))).config.data.rules.length,0);
    assert.equal(loads,initialLoads);
    assert.equal(hits.length,0);
    console.log('PASS cancel and Escape leave rules and page unchanged, default resets on reopen');
    await popup.click('#temporaryBatch');
    await page.waitForFunction(()=>window.recovered===2);
    await checkRoute('static.cdn.test',true);
    await checkRoute('notcdn.test',false);
    const stored=await worker.evaluate(()=>chrome.storage.local.get('config'));
    assert.equal(stored.config.data.rules.length,0);
    await popup.click('#undo');
    await popup.locator('#temporary').filter({hasText:'剩余'}).waitFor({state:'hidden'});
    await page.reload();
    await popup.locator('#heading').filter({hasText:'2 个域名'}).waitFor();
    console.log('PASS temporary batch routes via proxy without saving permanent rules');
    await popup.click('#batch');
    await expectDialog(['api.test','cdn.test']);
    await popup.click('#applyAdd');
    await page.waitForFunction(()=>window.recovered===2);
    assert.deepEqual([...new Set(hits)].sort(),['api.test','cdn.test','static.cdn.test']);
    await checkRoute('v2.api.test',true);
    await checkRoute('notapi.test',false);
    await popup.locator('#heading').filter({hasText:'失败请求'}).waitFor();
    assert.equal(await badge(),'');
    console.log('PASS batch add, automatic reload routes both scripts via proxy and clears badge');
    await popup.click('#undo');
    await popup.locator('#summary').filter({hasText:'0 条'}).waitFor();
    await page.reload();
    await popup.locator('#heading').filter({hasText:'2 个域名'}).waitFor();
    await popup.getByRole('button',{name:'加入代理并刷新 cdn.test'}).click();
    await expectDialog(['cdn.test']);
    await popup.selectOption('#confirmKind','exact');
    await popup.click('#applyAdd');
    await page.waitForFunction(()=>window.recovered===1);
    await checkRoute('static.cdn.test',false);
    await popup.locator('#heading').filter({hasText:'1 个域名'}).waitFor();
    await popup.locator('details summary').first().click();
    await popup.getByRole('button',{name:'忽略 api.test'}).click();
    await popup.locator('#heading').filter({hasText:'失败请求'}).waitFor();
    await page.reload();
    assert.equal(await badge(),'');
    console.log('PASS undo, single-host add, persistent ignore');
    await popup.click('#add');
    await expectDialog(['page.test']);
    await popup.click('#applyAdd');
    await page.waitForFunction(()=>window.recovered===1 && !document.querySelector('script[src]'));
    assert.ok(hits.includes('page.test'));
    await checkRoute('sub.page.test',true);
    await checkRoute('notpage.test',false);
    console.log('PASS current website confirmation, exact override and descendant routing');
    await page.goto('http://www.example.com:'+site.address().port+'/home');
    await popup.reload();
    await popup.locator('#host').filter({hasText:'www.example.com'}).waitFor();
    await popup.click('#add');
    await expectDialog(['example.com']);
    assert.ok(await popup.isChecked('#mainDomain'));
    if(process.env.PREVIEW) await popup.screenshot({path:'main-domain.png'});
    await popup.uncheck('#mainDomain');
    await expectDialog(['www.example.com']);
    await popup.check('#mainDomain');
    await popup.selectOption('#confirmKind','exact');
    assert.equal(await popup.innerText('#confirmHosts'),'www.example.com');
    await popup.click('#cancelAdd');
    await popup.click('#add');
    await expectDialog(['example.com']);
    await popup.click('#applyAdd');
    await page.waitForFunction(()=>window.recovered===1);
    const saved=await worker.evaluate(()=>chrome.storage.local.get('config'));
    assert.equal(saved.config.data.rules[0].host,'example.com');
    assert.equal(saved.config.data.rules[0].kind,'suffix');
    await checkRoute('api.example.com',true);
    console.log('PASS root domain preview, opt-out, exact, saved rule and sibling routing');
    const settings=await ctx.newPage();
    await settings.goto(root+'options.html');
    const delay=settings.locator('#timeoutSeconds');
    await settings.waitForFunction(()=>document.querySelector('#timeoutSeconds')?.value==='5');
    await delay.fill('1');
    await settings.click('#saveTimeout');
    await settings.locator('#timeoutStatus').filter({hasText:'已保存'}).waitFor();
    await settings.reload();
    await settings.waitForFunction(()=>document.querySelector('#timeoutSeconds')?.value==='1');
    await settings.close();
    await page.bringToFront();
    await page.goto('http://timeout.test:'+site.address().port+'/slow-demo',{waitUntil:'commit'});
    await popup.reload();
    await popup.locator('#heading').filter({hasText:'1 个域名等待响应'}).waitFor();
    assert.equal(await badge(),'1');
    assert.doesNotMatch(JSON.stringify(await session()),/token=hidden/);
    assert.equal(slowResponse.headersSent,false);
    if(process.env.TIMEOUT_PREVIEW) await popup.screenshot({path:'timeout.png'});
    slowResponse.writeHead(200,{'Content-Type':'text/javascript','Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*'});
    assert.ok(!slowResponse.destroyed && slowResponse.socket.writable);
    slowResponse.write('/*'+ 'x'.repeat(16384)+'*/\n');
    await popup.locator('#failures .failure').waitFor({state:'detached'});
    assert.equal(slowResponse.writableEnded,false);
    assert.equal(await page.evaluate(()=>document.readyState),'loading');
    assert.equal(await badge(),'');
    slowResponse.end('window.loaded=true;');
    await page.waitForFunction(()=>window.loaded===true);
    await page.reload({waitUntil:'commit'});
    await popup.locator('#heading').filter({hasText:'1 个域名等待响应'}).waitFor();
    await popup.getByRole('button',{name:'加入代理并刷新 waiting.test'}).click();
    await expectDialog(['waiting.test']);
    await popup.click('#applyAdd');
    await page.waitForFunction(()=>window.recovered===1);
    assert.equal(await badge(),'');
    console.log('PASS saved 1s timeout, pre-error badge, removal on headers, and proxy recovery without browser timeout');
    await popup.click('#monitor');
    await popup.waitForFunction(()=>!document.querySelector('#monitor').disabled);
    assert.equal(await popup.isChecked('#monitor'),false);
    if(!fixture) assert.equal(await worker.evaluate(()=>chrome.permissions.contains({permissions:['webRequest']})),false);
    assert.ok(!Object.keys(await session()).some(k=>k.startsWith('failures:')));
    console.log('PASS diagnostics off and session cleared',fixture?'(granted manifest fixture)':'(real optional grant revoked)');
  } catch(e) {
    console.log((await popup.innerText('body')).slice(0,400));
    throw e;
  } finally {await ctx.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  for(const s of [site,proxy]){s.close();s.closeAllConnections();}
  fs.rmSync(dir,{recursive:true,force:true});
});
