// Real WebSocket handshake and Socket.IO polling fixtures. All traffic stays on loopback.
const {chromium} = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {once} = require('node:events');

const dir = fs.mkdtempSync(path.join(os.tmpdir(),'localswitch-protocols-'));
const upgraded = new Set();
const slow = new Map();
let nextSlow = 0;
const server = http.createServer((req,res)=>{
  const url = new URL(req.url,'http://fixture.test');
  if (url.pathname === '/socket.io/') {
    res.setHeader('Access-Control-Allow-Origin','*');
    res.setHeader('Cache-Control','no-store');
    const status = Number(url.searchParams.get('status') || 200);
    if (status === 0) return;
    res.writeHead(status,{'Content-Type':'application/json'});
    return res.end(status >= 400 ? '{"error":"fixture"}' : '{"sid":"fixture"}');
  }
  if (url.pathname === '/api-missing') {
    res.writeHead(500,{'Access-Control-Allow-Origin':'*'});
    return res.end('missing');
  }
  res.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});
  res.end('<p>protocol fixture</p>');
});
function accept(req) {
  return crypto.createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
}
function switchProtocols(req,socket) {
  socket.write('HTTP/1.1 101 Switching Protocols\r\n'+
    'Upgrade: websocket\r\nConnection: Upgrade\r\n'+
    'Sec-WebSocket-Accept: '+accept(req)+'\r\n\r\n');
}
server.on('upgrade',(req,socket)=>{
  upgraded.add(socket);
  socket.on('close',()=>upgraded.delete(socket));
  const url = new URL(req.url,'http://fixture.test');
  if (url.pathname === '/slow') {
    const id = String(++nextSlow);
    slow.set(id,{req,socket});
    socket.on('close',()=>slow.delete(id));
    return;
  }
  if (url.pathname === '/ok') {
    switchProtocols(req,socket);
    return;
  }
  if (url.pathname === '/reset') return socket.destroy();
  const status = url.pathname === '/status' ? 500 : 404;
  socket.end('HTTP/1.1 '+status+' Fixture\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
});
function finishSlow() {
  for (const {req,socket} of slow.values()) {
    if (!socket.destroyed) {
      switchProtocols(req,socket);
      socket.end();
    }
  }
  slow.clear();
}

async function main() {
  fs.cpSync(path.resolve(__dirname,'../extension'),dir,{recursive:true});
  const manifestPath = path.join(dir,'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  manifest.permissions.push(...manifest.optional_permissions);
  manifest.host_permissions = manifest.optional_host_permissions;
  delete manifest.optional_permissions;
  delete manifest.optional_host_permissions;
  fs.writeFileSync(manifestPath,JSON.stringify(manifest));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const port = server.address().port;
  const ctx = await chromium.launchPersistentContext('',{
    channel:'chromium',headless:true,chromiumSandbox:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,
      '--host-resolver-rules=MAP *.test 127.0.0.1, EXCLUDE 127.0.0.1, MAP * ~NOTFOUND']
  });
  const popup = await ctx.newPage();
  try {
    ctx.setDefaultTimeout(6000);
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    await worker.evaluate(()=>chrome.storage.local.set({language:'zh'}));
    const root = new URL('.',worker.url()).href;
    await popup.goto(root+'popup.html');
    await popup.locator('#auto').check();
    const page = await ctx.newPage();
    await page.goto('http://page.test:'+port+'/');
    await popup.locator('#monitor').check();
    await page.reload();
    await popup.reload();
    await page.evaluate(port=>{
      window.okSocket = new WebSocket('ws://success.test:'+port+'/ok?token=secret');
    },port);
    await page.waitForFunction(()=>window.okSocket.readyState === WebSocket.OPEN);
    assert.doesNotMatch(await popup.innerText('#failures'),/success\.test/);
    await page.evaluate(()=>window.okSocket.close(1000));
    console.log('PASS successful 101 handshake and clean close are not failures');
    await page.evaluate(port=>{
      window.badSocket = new WebSocket('ws://broken.test:'+port+'/status?token=secret');
    },port);
    await popup.locator('#failures details').filter({hasText:'broken.test'}).waitFor();
    await popup.locator('#failures details').filter({hasText:'broken.test'}).click();
    const websocketText = await popup.innerText('#failures');
    assert.match(websocketText,/WebSocket/);
    assert.match(websocketText,/连接失败|ERR_FAILED/);
    assert.match(websocketText,/ws:\/\/broken\.test/);
    assert.doesNotMatch(websocketText,/token|secret/);
    console.log('PASS WebSocket handshake failure, resource label and URL redaction');
    await page.evaluate(port=>{
      window.resetSocket = new WebSocket('ws://reset.test:'+port+'/reset');
    },port);
    await popup.locator('#failures details').filter({hasText:'reset.test'}).waitFor();
    assert.match(await popup.innerText('#failures'),/WebSocket/);
    console.log('PASS real WebSocket reset is classified and displayed');
    await page.evaluate(async({port})=>{
      await fetch('http://realtime.test:'+port+'/socket.io/?EIO=4&transport=polling&sid=private&status=500').catch(()=>{});
      await fetch('http://realtime.test:'+port+'/api-missing').catch(()=>{});
    },{port});
    await popup.locator('#failures details').filter({hasText:'realtime.test'}).waitFor();
    await popup.locator('#failures details').filter({hasText:'realtime.test'}).click();
    const socketioText = await popup.innerText('#failures');
    assert.match(socketioText,/Socket\.IO/);
    assert.match(socketioText,/HTTP 500/);
    assert.match(socketioText,/socket\.io\//);
    assert.doesNotMatch(socketioText,/api-missing|sid|private|EIO/);
    const session = await worker.evaluate(()=>chrome.storage.session.get(null));
    assert.doesNotMatch(JSON.stringify(session),/secret|private|EIO|token|sid/);
    console.log('PASS Socket.IO polling 500, ordinary API exclusion and session redaction');
    await page.goto('http://page.test:'+port+'/');
    await popup.reload();
    assert.doesNotMatch(await popup.innerText('#failures'),/broken\.test|realtime\.test|reset\.test/);
    console.log('PASS top-level navigation clears protocol diagnostics');
    await popup.evaluate(async()=>{
      const {data} = await chrome.runtime.sendMessage({type:'read'});
      const cfg = {...data.cfg,timeoutSeconds:1};
      const result = await chrome.runtime.sendMessage({type:'save',data:cfg,revision:data.revision});
      if (result.error) throw new Error(result.error);
    });
    await page.evaluate(port=>{
      window.slowSocket = new WebSocket('ws://slow.test:'+port+'/slow?token=secret');
    },port);
    await popup.locator('#heading').filter({hasText:'等待响应'}).waitFor();
    await popup.locator('#failures details').filter({hasText:'slow.test'}).click();
    assert.match(await popup.innerText('#failures'),/WebSocket/);
    finishSlow();
    await popup.locator('#failures details').filter({hasText:'slow.test'}).waitFor({state:'detached'});
    console.log('PASS slow WebSocket warning and cleanup after handshake response');
    await popup.locator('#monitor').uncheck();
    assert.equal(await worker.evaluate(()=>chrome.action.getBadgeText({})), '');
    const cleared = await worker.evaluate(()=>chrome.storage.session.get(null));
    assert.equal(Object.keys(cleared).some(k=>k.startsWith('failures:')||k.startsWith('slow:')),false);
    console.log('PASS monitor shutdown clears protocol diagnostics');
  } finally {
    await ctx.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>{
  for (const socket of upgraded) socket.destroy();
  for (const {socket} of slow.values()) socket.destroy();
  if (server.listening) {
    server.close();
    server.closeAllConnections();
  }
  fs.rmSync(dir,{recursive:true,force:true});
});
