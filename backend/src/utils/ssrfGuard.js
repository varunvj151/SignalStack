// src/utils/ssrfGuard.js
// SSRF (Server-Side Request Forgery) protection and DNS IP pinning helpers.
//
// Why this exists:
//   When SignalStack checks a user-supplied URL, an attacker could supply
//   http://localhost:5000, http://127.0.0.1, http://169.254.169.254 (cloud
//   metadata), http://[::1], or a domain whose DNS resolves to a private IP
//   (or switches IPs between check and connect — "DNS rebinding").
//
// How this protects against SSRF:
//   1. Allow only http: and https: schemes.
//   2. Reject localhost, *.localhost, *.local, *.internal hostnames.
//   3. Reject literal non-public IPs using ipaddr.js (loopback, private,
//      link-local, CGNAT, unspecified, multicast, broadcast, reserved,
//      IPv4-mapped IPv6, NAT64, 6to4, teredo, uniqueLocal, etc.).
//   4. Resolve DNS once for domains, validate ALL returned IPv4/IPv6
//      addresses, and return a pinned IP so the socket connects ONLY to
//      that validated address (preventing DNS rebinding).

const dns = require('dns');
const net = require('net');
const ipaddr = require('ipaddr.js');

class SsrfBlockedError extends Error {
  constructor(message = 'Target URL is not permitted for monitoring checks.') {
    super(message);
    this.name = 'SsrfBlockedError';
    this.code = 'SSRF_BLOCKED';
    this.statusCode = 400;
  }
}

class DnsResolutionError extends Error {
  constructor(message = 'DNS resolution failed for target host.') {
    super(message);
    this.name = 'DnsResolutionError';
    this.code = 'DNS_ERROR';
  }
}

/**
 * Returns true only if the given IPv4 or IPv6 string represents a publicly
 * routable unicast address. Rejects loopback, private, link-local, unique-local,
 * CGNAT, unspecified, multicast, broadcast, reserved, tunneling, and
 * IPv4-mapped non-public addresses.
 *
 * @param {string} ipAddress
 * @returns {boolean}
 */
function isPublicIp(ipAddress) {
  if (typeof ipAddress !== 'string' || !ipAddress || ipAddress.includes('%')) {
    return false;
  }

  if (!ipaddr.isValid(ipAddress)) {
    return false;
  }

  let parsed = ipaddr.parse(ipAddress);

  // Unwrap IPv4-mapped IPv6 addresses (e.g., ::ffff:127.0.0.1 -> 127.0.0.1)
  // so loopback/private/link-local IPv4 targets cannot hide behind IPv6 syntax.
  if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) {
    parsed = parsed.toIPv4Address();
  }

  return parsed.range() === 'unicast';
}

function isBlockedHostname(hostname) {
  const normalized = hostname.toLowerCase().replace(/\.+$/, '');
  if (!normalized) {
    return true;
  }

  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized.endsWith('.local') ||
    normalized.endsWith('.internal')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates the URL protocol, hostname, and resolved IP addresses, returning
 * the single pinned IP address to which the HTTP socket must connect.
 *
 * @param {string} targetUrl
 * @param {Function} [dnsLookup]
 * @returns {Promise<{
 *   parsedUrl: URL,
 *   hostname: string,
 *   port: number,
 *   pinnedIp: string,
 *   family: 4 | 6,
 *   isIpLiteral: boolean,
 *   validatedAddresses: Array<{ address: string, family: number }>
 * }>}
 */
async function resolveAndValidateTarget(targetUrl, dnsLookup = dns.promises.lookup) {
  if (typeof targetUrl !== 'string' || targetUrl.trim().length === 0) {
    throw new SsrfBlockedError('Target URL is invalid.');
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(targetUrl.trim());
  } catch {
    throw new SsrfBlockedError('Target URL is invalid.');
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new SsrfBlockedError('Only HTTP and HTTPS targets are permitted.');
  }

  // URL.hostname keeps brackets around IPv6 literals, e.g. "[::1]" -> "::1"
  const rawHostname = parsedUrl.hostname;
  const cleanHost = rawHostname.startsWith('[') && rawHostname.endsWith(']')
    ? rawHostname.slice(1, -1)
    : rawHostname;

  if (!cleanHost || isBlockedHostname(cleanHost)) {
    throw new SsrfBlockedError();
  }

  const defaultPort = parsedUrl.protocol === 'https:' ? 443 : 80;
  const port = parsedUrl.port ? Number(parsedUrl.port) : defaultPort;

  const ipFamily = net.isIP(cleanHost);
  if (ipFamily !== 0) {
    if (!isPublicIp(cleanHost)) {
      throw new SsrfBlockedError();
    }

    return {
      parsedUrl,
      hostname: cleanHost,
      port,
      pinnedIp: cleanHost,
      family: ipFamily,
      isIpLiteral: true,
      validatedAddresses: [{ address: cleanHost, family: ipFamily }],
    };
  }

  // Domain name: resolve ALL A and AAAA records once and validate every IP.
  let records;
  try {
    records = await dnsLookup(cleanHost, { all: true, verbatim: true });
  } catch {
    throw new DnsResolutionError();
  }

  if (!Array.isArray(records) || records.length === 0) {
    throw new DnsResolutionError();
  }

  for (const record of records) {
    if (!record || typeof record.address !== 'string' || !isPublicIp(record.address)) {
      throw new SsrfBlockedError();
    }
  }

  // Prefer IPv4 if present among validated public addresses for broad network
  // compatibility, while guaranteeing the chosen IP was validated above.
  const selected = records.find((record) => record.family === 4) || records[0];

  return {
    parsedUrl,
    hostname: cleanHost,
    port,
    pinnedIp: selected.address,
    family: selected.family === 6 ? 6 : 4,
    isIpLiteral: false,
    validatedAddresses: records,
  };
}

module.exports = {
  SsrfBlockedError,
  DnsResolutionError,
  isPublicIp,
  resolveAndValidateTarget,
};
