// Independent test copy with HTTP site access to emulate a popup granted access
// to an active tab. No requests are forwarded and all test hosts are loopback.
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'localswitch-loading-'));
const hits = [];
const direct = http.createServer((req,res)=>{
  if (req.url.startsWith('/pending') || req.url==='/stuck.js') return; // no response headers
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end(req.url==='/partial' ? '<p>Loading</p><script src="/stuck.js"></script>' : 'previous');
});
const proxy = http.createServer((req,res)=>{
  const u = new URL(req.url);
  if (u.pathname!=='/favicon.ico') hits.push(u.href);
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end('<p id="recovered">proxy</p>');
});
async function main() {
  fs.cpSync(path.resolve(__dirname,'../extension'),dir,{recursive:true});
  const file=path.join(dir,'manifest.json');
  const manifest=JSON.parse(fs.readFileSync(file));
  manifest.host_permissions=['http://*.test/*'];
  fs.writeFileSync(file,JSON.stringify(manifest));
  for (const server of [direct,proxy]) {
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
  }
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium',chromiumSandbox:true,headless:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,
      '--host-resolver-rules=MAP *.test 127.0.0.1, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND']
  });
  try {
    ctx.setDefaultTimeout(5000);
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await worker.evaluate(()=>chrome.storage.local.set({language:'zh'}));
    const popup=await ctx.newPage();
    await popup.goto(new URL('popup.html',worker.url()).href);
    await popup.click('#auto');
    await popup.locator('#status').filter({hasText:'自动切换'}).waitFor();
    await popup.evaluate(async port=>{
      const {data}=await chrome.runtime.sendMessage({type:'read'});
      data.cfg.profiles.push({id:crypto.randomUUID(),name:'本机代理',scheme:'http',host:'127.0.0.1',port});
      const result=await chrome.runtime.sendMessage({type:'save',data:data.cfg,revision:data.revision});
      if (result.error) throw Error(result.error);
    },proxy.address().port);
    const page=await ctx.newPage();
    const url=(host,route)=>'http://'+host+':'+direct.address().port+route;
    const current=()=>worker.evaluate(async()=>{
      const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
      return {url:tab.url,pendingUrl:tab.pendingUrl,status:tab.status};
    });
    await page.goto(url('old.test','/home'));
    async function stalled(host,route,action) {
      const to=url(host,route);
      const arrived=new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(new Error('Stalled request did not arrive')),5000);
        function seen(req) {
          if (req.url!==route) return;
          direct.off('request',seen);
          clearTimeout(timer);
          resolve();
        }
        direct.on('request',seen);
      });
      const inflight=page.goto(to,{timeout:12000}).catch(()=>{});
      await arrived;
      await worker.evaluate(async target=>{
        for (let i=0;i<100;i++) {
          const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
          if ((tab.pendingUrl || tab.url)===target && tab.status==='loading') return;
          await new Promise(r=>setTimeout(r,20));
        }
      },to);
      const tab=await current();
      console.log('Loading fixture',tab);
      assert.equal(tab.status,'loading');
      assert.equal(tab.pendingUrl || tab.url,to);
      await popup.reload();
      await popup.locator('#current').waitFor();
      assert.equal(await popup.innerText('#host'),host);
      if (action==='quick') {
        await popup.click('#add');
        await popup.click('#applyAdd');
      } else await popup.click(action);
      await page.locator('#recovered').waitFor();
      await inflight;
      assert.equal(page.url(),to);
      assert.equal(hits.filter(h=>h===to).length,1);
      console.log('PASS',host,action,'one proxied main request, intended URL retained');
    }
    await stalled('slow.test','/pending?item=42','quick');
    await stalled('partial.test','/partial','#temp');
    await stalled('global.test','/pending?item=456','#global');
    assert.equal(hits.length,3);
  } finally { await ctx.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
  for (const s of [direct,proxy]) { s.close(); s.closeAllConnections(); }
  fs.rmSync(dir,{recursive:true,force:true});
});
