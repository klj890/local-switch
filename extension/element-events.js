// Isolated top-frame listener, registered only after the extra opt-in.
// No DOM writes, page script bridge, storage access or network calls.
(() => {
  const seen = new Set();
  const types = {IMG:'image',SCRIPT:'script',LINK:'stylesheet',AUDIO:'media',VIDEO:'media'};
  function report(event) {
    const el = event.target;
    if (!event.isTrusted || !(el instanceof HTMLElement) || !Object.hasOwn(types,el.tagName)) return;
    const link = el.tagName === 'LINK';
    if (link && !el.relList.contains('stylesheet')) return;
    const raw = link ? el.href : el.currentSrc || el.src;
    if (!raw || seen.size >= 64) return;
    let url;
    try { url = new URL(raw); } catch { return; }
    if (!['http:','https:'].includes(url.protocol)) return;
    const address = (url.origin + url.pathname).slice(0,512);
    const resourceType = types[el.tagName];
    const key = resourceType + ':' + address;
    if (seen.has(key)) return;
    seen.add(key);
    // Give Chrome's more precise HTTP / network events priority.
    setTimeout(()=>{
      if (!seen.has(key) || !chrome.runtime?.id) return;
      chrome.runtime.sendMessage({type:'elementFailure',resourceType,address}).catch(()=>{});
    },180);
  }
  function stop() {
    seen.clear();
    window.removeEventListener('error',report,true);
    chrome.runtime.onMessage.removeListener(control);
  }
  function control(message,sender,respond) {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === 'stopElements') stop();
    if (message.type === 'elementDocument') respond(true);
  }
  chrome.runtime.onMessage.addListener(control);
  window.addEventListener('error',report,true);
  window.addEventListener('pagehide',()=>seen.clear());
})();
