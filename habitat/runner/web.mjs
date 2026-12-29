// web_read's fetcher (Phase 3 Step 9, decision D-3-6; Brauk approved
// 2026-12-16 with gate class SAFE). The fetch lives on the runner —
// the component built to face untrusted work — never in the backend.
//
// Egress policy is the boundary:
// - http/https only.
// - The host must resolve (ALL addresses checked) exclusively to
//   public addresses: no loopback, private, link-local, CGNAT,
//   multicast, or reserved ranges, v4 or v6 (v4-mapped v6 included).
// - Redirects are followed manually (max 5) and every hop is
//   re-validated from scratch — a redirect is a new destination.
// Known limit, stated plainly: validation happens at resolve time;
// the connection that follows re-resolves. The window is narrow and
// the check repeats per hop, but IP pinning is not claimed.

import dns from 'node:dns/promises';
import net from 'node:net';

function ipv4Parts(ip) {
  const parts = ip.split('.').map((p) => Number(p));
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}

export function isPublicAddress(ip) {
  if (typeof ip !== 'string') return false;
  if (net.isIPv4(ip)) {
    const [a, b] = ipv4Parts(ip);
    if (a === 0) return false;                       // 0.0.0.0/8 "this host"
    if (a === 10) return false;                      // private
    if (a === 127) return false;                     // loopback
    if (a === 169 && b === 254) return false;        // link-local
    if (a === 172 && b >= 16 && b <= 31) return false; // private
    if (a === 192 && b === 168) return false;        // private
    if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT (tailnet range lives here)
    if (a === 192 && b === 0) return false;          // 192.0.0.0/24 + TEST-NET-1 base
    if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
    if (a === 198 && b === 51) return false;         // TEST-NET-2
    if (a === 203 && b === 0) return false;          // TEST-NET-3
    if (a >= 224) return false;                      // multicast + reserved + broadcast
    return true;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPublicAddress(mapped[1]);
    if (/^fe[89ab]/.test(lower)) return false;       // link-local fe80::/10
    if (/^f[cd]/.test(lower)) return false;          // unique local fc00::/7
    if (lower.startsWith('ff')) return false;        // multicast
    if (lower.startsWith('2001:db8')) return false; // documentation
    return true;
  }
  return false;
}

export async function assertPublicUrl(rawUrl, lookup = dns.lookup) {
  let url;
  try { url = new URL(rawUrl); } catch { throw new Error('invalid URL'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`refused: protocol ${url.protocol} is not web egress`);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new Error(`refused: ${host} is not a public address`);
    return url;
  }
  let addresses;
  try { addresses = await lookup(host, { all: true }); } catch { throw new Error(`refused: cannot resolve ${host}`); }
  if (!addresses.length) throw new Error(`refused: cannot resolve ${host}`);
  for (const { address } of addresses) {
    if (!isPublicAddress(address)) throw new Error(`refused: ${host} resolves to non-public address ${address}`);
  }
  return url;
}

export function extractReadable(html, finalUrl) {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  const text = html
    .replace(/<title[^>]*>[\s\S]*?<\/title>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return { url: finalUrl, title, text };
}

const MAX_REDIRECTS = 5;
const MAX_BODY = 2_000_000;
const FETCH_TIMEOUT_MS = 15_000;

export async function webRead(rawUrl, { lookup, fetchImpl } = {}) {
  const doFetch = fetchImpl ?? fetch;
  let current = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const url = await assertPublicUrl(current, lookup);
    const res = await doFetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'ConstellationAgent/2.0 web_read', Accept: 'text/html,application/xhtml+xml,text/plain,application/json' },
    });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) throw new Error(`HTTP ${res.status} redirect without a location`);
      if (hop === MAX_REDIRECTS) throw new Error('refused: too many redirects');
      current = new URL(location, url).toString();
      continue;
    }
    const body = await res.text();
    if (body.length > MAX_BODY) throw new Error('refused: response too large');
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url.hostname}`);
    return { status: res.status, ...extractReadable(body, url.toString()) };
  }
  throw new Error('refused: too many redirects');
}
