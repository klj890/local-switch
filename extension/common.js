import {targetName} from './model.js';
export const $ = id => document.getElementById(id);
export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function status({active, cfg, blocked}) {
  return blocked || ({off: '未接管 Chrome', unknown: '设置已变化，请重新选择', auto: '自动切换'})[active]
    || targetName(cfg, active);
}
export async function request(type, details = {}) {
  const result = await chrome.runtime.sendMessage({type, ...details});
  if (result.error) throw new Error(result.error);
  return result.data;
}
export function observe(refresh) {
  chrome.proxy.settings.onChange.addListener(refresh);
  chrome.storage.local.onChanged.addListener(refresh);
  window.addEventListener('focus', refresh);
}
