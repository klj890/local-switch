import {requestInfo} from './diagnostics.js';

export const elementGrant = {permissions:['scripting']};
const id = 'localswitch-elements';
const registration = {id, matches:['http://*/*','https://*/*'], js:['element-events.js'],
  runAt:'document_start', allFrames:false, world:'ISOLATED'};

export async function enableElements(want) {
  const api = chrome.scripting;
  if (want) {
    if (!api || !await chrome.permissions.contains(elementGrant)) return false;
    const exists = await api.getRegisteredContentScripts({ids:[id]});
    if (!exists.length) await api.registerContentScripts([registration]);
    await chrome.storage.local.set({elements:true});
  } else {
    if (api && await chrome.permissions.contains(elementGrant)) {
      const exists = await api.getRegisteredContentScripts({ids:[id]});
      if (exists.length) await api.unregisterContentScripts({ids:[id]});
    }
    await chrome.storage.local.remove('elements');
    // Unregistering prevents new injections. Stop live documents separately.
    const tabs = await chrome.tabs.query({});
    await Promise.all(tabs.filter(tab=>Number.isInteger(tab.id)).map(tab=>
      chrome.tabs.sendMessage(tab.id,{type:'stopElements'},{frameId:0}).catch(()=>{})));
  }
  return want;
}

export function elementInfo(message,sender) {
  if (sender.id!==chrome.runtime.id || !sender.tab || sender.tab.incognito ||
      !Number.isInteger(sender.tab.id) || sender.tab.id<0 || sender.frameId!==0 ||
      !sender.documentId || sender.documentLifecycle!=='active' || !/^https?:\/\//i.test(sender.url) ||
      typeof message.address!=='string' || message.address.length>512 ||
      !['image','script','stylesheet','media'].includes(message.resourceType)) return null;
  const info=requestInfo(message.address);
  return info && {...info,code:'elementError',resourceType:message.resourceType};
}
