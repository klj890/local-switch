export const grants = {permissions:['webRequest'], origins:['http://*/*','https://*/*']};
const failures = {
  ERR_CONNECTION_TIMED_OUT:'连接超时', ERR_TIMED_OUT:'请求超时',
  ERR_CONNECTION_RESET:'连接被重置', ERR_NAME_NOT_RESOLVED:'DNS 解析失败',
  ERR_NAME_RESOLUTION_FAILED:'DNS 解析失败', ERR_CONNECTION_REFUSED:'连接被拒绝',
  ERR_ADDRESS_UNREACHABLE:'目标地址不可达', ERR_CONNECTION_CLOSED:'连接已关闭',
  ERR_CONNECTION_FAILED:'连接失败', ERR_CONNECTION_ABORTED:'连接中断',
  ERR_EMPTY_RESPONSE:'服务器无响应', ERR_PROXY_CONNECTION_FAILED:'本机代理连接失败',
  ERR_TUNNEL_CONNECTION_FAILED:'代理隧道建立失败', ERR_SOCKS_CONNECTION_FAILED:'SOCKS 连接失败',
  ERR_SOCKS_CONNECTION_HOST_UNREACHABLE:'SOCKS 无法访问目标', ERR_DNS_TIMED_OUT:'DNS 解析超时'
};
export function siteHost(raw) {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/\.$/,'');
    if (!['http:','https:'].includes(u.protocol) || !/^[a-z0-9.-]+$/.test(host)
      || /^(?:127\.|169\.254\.|0\.0\.0\.0$)|(^|\.)localhost$/.test(host)) return '';
    return host;
  } catch { return ''; }
}
export function failureOf({url,error,tabId}) {
  const code = error?.replace(/^net::/,'');
  if (!Number.isInteger(tabId) || tabId < 0 || !Object.hasOwn(failures,code)) return null;
  const host = siteHost(url);
  if (!host) return null;
  const u = new URL(url);
  // Never retain the original URL, credentials, query parameters or fragments.
  const path = u.pathname.split('/').map(part =>
    /%40|@/.test(part) || part.length > 32 || /^\d{8,}$/.test(part) ? '…' : part).join('/');
  return {host, url:(u.origin + path).slice(0,240), code, reason:failures[code],
    proxyError:/^ERR_(PROXY|TUNNEL|SOCKS)/.test(code)};
}
export function aggregate(groups, failure) {
  const rows = [...groups];
  let row = rows.find(r=>r.host === failure.host);
  if (!row) {
    if (rows.length >= 32) rows.pop();
    row = {host:failure.host,count:0,items:[]};
    rows.push(row);
  }
  row.count++;
  row.items = [failure,...row.items.filter(item=>item.url !== failure.url)].slice(0,5);
  return rows.sort((a,b)=>b.count-a.count);
}
