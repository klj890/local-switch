import {suffixes} from './public-suffixes.js';

// Inputs are canonical ASCII hostnames from URL.hostname. Unknown suffixes
// are kept intact so that private networks aren't silently grouped together.
function mainDomain(host) {
  if (/^[0-9.]+$/.test(host) || host.includes(':')) return host;
  const labels = host.split('.');
  for (let i=0; i<labels.length; i++) {
    const suffix = labels.slice(i).join('.');
    if (suffixes.has('!'+suffix)) return suffix;
    if (suffixes.has(suffix) || suffixes.has('*.'+labels.slice(i+1).join('.'))) {
      return i === 0 ? host : labels.slice(i-1).join('.');
    }
  }
  return host;
}

export function suggestHosts(hosts, useMainDomain = true) {
  return [...new Set(useMainDomain ? hosts.map(mainDomain) : hosts)];
}
