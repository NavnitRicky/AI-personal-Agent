// URL validation + SSRF protection for the agent's browser tools.
//
// The agent opens URLs the user asks for (and URLs found in search
// results). A URL is only fetchable when it is a public http(s) address.
// Blocked: other schemes (file:, ftp:, javascript:, data: ...), private
// / loopback / link-local / reserved IP ranges, cloud metadata
// endpoints, and hostnames that resolve to a blocked address. Webpage
// content is untrusted data — this module only decides whether a URL
// may be opened, never what the page means.
const dns = require('dns').promises;
const net = require('net');

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
]);

// IPv4 ranges that are never public (RFC 1918, loopback, link-local,
// CGNAT, documentation, multicast, reserved).
function isBlockedIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  if (Number.isNaN(a) || Number.isNaN(b)) return true;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && ip.startsWith('192.0.0.')) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && ip.startsWith('192.0.2.')) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 198 && b === 51) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  if (a === 0) return true; // 0.0.0.0/8
  return false;
}

// IPv6: loopback, unspecified, link-local, unique-local, documentation.
function isBlockedIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::') return true;
  if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true; // fe80::/10
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 unique-local
  if (lower.startsWith('2001:db8')) return true; // documentation
  if (lower.startsWith('ff')) return true; // multicast
  return false;
}

function isBlockedIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) return isBlockedIPv4(ip);
  if (version === 6) return isBlockedIPv6(ip);
  return true; // not a parseable IP — treat as blocked
}

// Validate a URL string for the browser. Returns the normalized URL
// string, or throws with a clear reason. DNS is resolved here so a
// hostname pointing at a private address is caught too.
async function validateUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') throw new Error('A URL is required.');
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Not a valid URL: ${rawUrl}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`Only http and https URLs can be opened (got ${url.protocol}).`);
  }
  const host = url.hostname.toLowerCase();
  if (!host || BLOCKED_HOSTNAMES.has(host)) {
    throw new Error(`That address is not allowed: ${host || rawUrl}`);
  }
  if (url.username || url.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  // Direct IP literal — check the range immediately.
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new Error(`That address is not public: ${host}`);
    return url.toString();
  }
  // Hostname — resolve and check every answer (a name can return
  // several addresses; one private answer blocks the whole host).
  let answers;
  try {
    answers = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new Error(`Could not resolve that address: ${host}`);
  }
  if (!answers.length) throw new Error(`Could not resolve that address: ${host}`);
  for (const { address } of answers) {
    if (isBlockedIp(address)) {
      throw new Error(`That address resolves to a private network address and is not allowed: ${host}`);
    }
  }
  return url.toString();
}

module.exports = { validateUrl, isBlockedIp };
