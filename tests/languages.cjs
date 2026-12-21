// Exercise the packaged extension in a clean profile, without granting site access.
const {chromium}=require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
async function run() {
  const dir=path.resolve(__dirname,'../extension');
  const ctx=await chromium.launchPersistentContext('',{
    channel:'chromium', headless:true, chromiumSandbox:true,
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,'--host-resolver-rules=MAP * ~NOTFOUND']
  });
  try {
    ctx.setDefaultTimeout(6000);
    const worker=ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
    const base=new URL('.',worker.url()).href;
    const errors=[];
    const options=await ctx.newPage(), popup=await ctx.newPage();
    for (const page of [options,popup]) page.on('pageerror',e=>errors.push(e.message));
    await options.goto(base+'options.html');
    await popup.goto(base+'popup.html');
    await options.locator('#language:enabled').waitFor();
    assert.equal(await options.inputValue('#language'),'auto');
    const system=await worker.evaluate(()=>chrome.i18n.getUILanguage());
    const expected=({zh:'zh-CN',ja:'ja',ko:'ko'})[system.split(/[-_]/)[0]] ?? 'en';
    assert.equal(await options.locator('html').getAttribute('lang'),expected);
    async function choose(value,lang) {
      const nav=options.waitForEvent('load');
      await options.selectOption('#language',value);
      await nav;
      for (const page of [options,popup]) {
        await page.locator('html[lang="'+lang+'"]:not([data-translating]) body').waitFor();
      }
      await options.locator('#addRule:enabled').waitFor();
      assert.equal(await options.inputValue('#language'),value);
    }
    for (const [pref,lang,heading,global,auto] of [
      ['ko','ko','프록시 설정','전체','자동 전환'],
      ['ja','ja','プロキシ設定','全体','自動切替'],
      ['en','en','Proxy settings','Global','Auto'],
      ['zh','zh-CN','代理设置','全局','自动切换']
    ]) {
      await choose(pref,lang);
      assert.equal(await options.innerText('h2'),heading);
      assert.equal(await popup.innerText('label.mode:first-of-type'),global);
      if (lang==='ko') {
        await options.click('#addProfile');
        await options.fill('#name','Proxy A');
        await options.fill('#port','7890');
        await options.click('button[type=submit]');
        await options.locator('#profiles .item').waitFor();
        await options.fill('#timeoutSeconds','3');
        await options.click('#saveTimeout');
        await options.locator('#timeoutStatus').filter({hasText:'저장'}).waitFor();
        await popup.click('#global');
        await popup.locator('#status').filter({hasText:'전체 · Proxy A'}).waitFor();
        await popup.click('#auto');
      }
      await popup.locator('#status').filter({hasText:auto}).waitFor();
      assert.equal(await options.inputValue('#timeoutSeconds'),'3');
      await options.click('#addRule');
      await options.fill('#domain','invalid/');
      await options.click('button[type=submit]');
      await options.locator('#error:not(:empty)').waitFor();
      assert.ok((await options.innerText('#error')).includes('example.com'));
      if (lang==='ko') assert.match(await options.innerText('#error'),/[가-힣]/);
      await options.click('#cancel');
      await options.locator('#profiles').filter({hasText:'Proxy A'}).waitFor();
      for (const page of [options,popup]) {
        assert.equal(await page.evaluate(()=>document.body.scrollWidth<=document.body.clientWidth),true);
        if (lang==='en') assert.doesNotMatch((await page.innerText('body')).replace(/^(简体中文|日本語)$/gm,''),/[\u4e00-\u9fff]/);
      }
      console.log('PASS',lang,heading,auto,'stored config preserved');
    }
    await choose('auto',expected);
    assert.deepEqual(errors,[]);
    const settings=await worker.evaluate(()=>chrome.storage.local.get(null));
    assert.equal(settings.language,undefined);
    assert.equal(settings.config.data.language,undefined);
    console.log('PASS system locale fallback, local preference separate from export');
  } finally { await ctx.close(); }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
