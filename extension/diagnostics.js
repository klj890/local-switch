export const grants = {permissions:['webRequest'], origins:['http://*/*','https://*/*','ws://*/*','wss://*/*']};
const failures = new Set([
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ERR_CONNECTION_RESET',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ERR_CONNECTION_REFUSED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_ABORTED',
  'ERR_EMPTY_RESPONSE',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_FAILED',
  'ERR_SOCKS_CONNECTION_HOST_UNREACHABLE',
  'ERR_DNS_TIMED_OUT'
]);
export function siteHost(raw) {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase().replace(/\.$/,'');
    if (!['http:','https:','ws:','wss:'].includes(u.protocol) || !/^[a-z0-9.-]+$/.test(host)
      || /^(?:127\.|169\.254\.|0\.0\.0\.0$)|(^|\.)localhost$/.test(host)) return '';
    return host;
  } catch { return ''; }
}
const resourceTypes = new Set(['image','stylesheet','script','font','media','object','sub_frame','websocket','socketio']);
function requestKind(raw, type) {
  if (type === 'websocket') return 'websocket';
  if (type === 'xmlhttprequest') {
    try {
      const u = new URL(raw);
      if (u.pathname === '/socket.io/' && u.searchParams.get('transport') === 'polling') return 'socketio';
    } catch { return type; }
  }
  return type;
}
export function responseFailure({url,statusCode:status,tabId,type}) {
  const kind = requestKind(url,type);
  if (!Number.isInteger(tabId) || tabId < 0 || !resourceTypes.has(kind) ||
      !Number.isInteger(status) || status < 400 || status > 599) return null;
  const info = requestInfo(url);
  return info && {...info,code:'httpError',status,resourceType:kind};
}
export function failureOf({url,error,tabId,type}) {
  const code = error?.replace(/^net::/,'');
  const handshakeFailure = type === 'websocket' && ['ERR_FAILED','ERR_WEBSOCKET_CONNECTION_FAILED'].includes(code);
  if (!Number.isInteger(tabId) || tabId < 0 || (!failures.has(code) && !handshakeFailure)) return null;
  const kind = requestKind(url,type);
  const info = requestInfo(url);
  return info && {...info, code, resourceType:resourceTypes.has(kind) ? kind : undefined, proxyError:/^ERR_(PROXY|TUNNEL|SOCKS)/.test(code)};
}
export function requestInfo(url, type) {
  const host = siteHost(url);
  if (!host) return null;
  const u = new URL(url);
  // Discard credentials, query, fragment and high-risk path components before tracking.
  const path = u.pathname.split('/').map(part =>
    /%40|@/.test(part) || part.length > 32 || /^\d{8,}$/.test(part) ? '…' : part).join('/');
  const info = {host, url:(u.origin + path).slice(0,240)};
  const kind = type === undefined ? null : requestKind(url,type);
  if (kind === 'websocket' || kind === 'socketio') info.resourceType = kind;
  return info;
}

// Pending requests are a live overlay. They never increment permanent error counts.
export function combineRows(failures, slow) {
  const rows = failures.map(row=>({...row,items:[...row.items]}));
  for (const {info} of slow) {
    let row = rows.find(r=>r.host === info.host);
    if (!row) {
      if (rows.length >= 32) continue;
      row = {host:info.host,count:0,items:[]};
      rows.push(row);
    }
    row.waiting = (row.waiting ?? 0)+1;
    if (!row.items.some(item=>item.url===info.url)) {
      row.items.push({...info,code:'waiting'});
      row.items = row.items.slice(0,5);
    }
  }
  return rows;
}
export function aggregate(groups, failure) {
  const rows = [...groups];
  let row = rows.find(r=>r.host === failure.host);
  if (!row) {
    if (rows.length >= 32) rows.pop();
    row = {host:failure.host,count:0,items:[]};
    rows.push(row);
  }
  const same = item=>item.url===failure.url && item.resourceType===failure.resourceType;
  const previous = row.items.find(same);
  // DOM and network notifications can arrive in either order.
  if (previous && failure.code === 'elementError') return rows;
  if (previous?.code !== 'elementError') row.count++;
  row.items = [failure,...row.items.filter(item=>!same(item))].slice(0,5);
  return rows.sort((a,b)=>b.count-a.count);
}
