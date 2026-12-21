import {messages} from './messages.js';

export const languages = ['zh','en','ja','ko'];
let current = 'zh';
const catalog = {...messages};

export function resolveLanguage(value, browserLanguage) {
  const code = String(value === 'auto' ? browserLanguage : value).toLowerCase().split(/[-_]/)[0];
  return languages.includes(code) ? code : 'en';
}
export function useLanguage(value) {
  current = resolveLanguage(value);
}
export function language() {
  return current;
}
export function t(key,...args) {
  if (!Object.hasOwn(catalog,key)) throw new Error('Missing translation: '+key);
  const value = catalog[key][languages.indexOf(current)];
  return value.replace(/\{(\d+)\}/g,(_,i)=>String(args[i] ?? ''));
}
export async function initLanguage(extra = {}) {
  Object.assign(catalog,extra);
  const {language:pref='auto'} = await chrome.storage.local.get('language');
  useLanguage(resolveLanguage(pref,chrome.i18n.getUILanguage()));
  document.documentElement.lang = current==='zh' ? 'zh-CN' : current;
  for (const attr of ['','placeholder','aria-label','title']) {
    const marker = 'data-i18n'+(attr ? '-'+attr : '');
    for (const node of document.querySelectorAll('['+marker+']')) {
      const text = t(node.getAttribute(marker));
      if (attr) node.setAttribute(attr,text);
      else node.textContent = text;
    }
  }
  chrome.storage.local.onChanged.addListener(changes=>{
    if (changes.language && (changes.language.newValue ?? 'auto') !== pref) location.reload();
  });
  document.documentElement.removeAttribute('data-translating');
  return pref;
}
export async function setLanguage(value) {
  if (value==='auto') await chrome.storage.local.remove('language');
  else if (languages.includes(value)) await chrome.storage.local.set({language:value});
}
