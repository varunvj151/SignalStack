// src/services/monitoringService.js
// Performs a manual HTTP/HTTPS GET health check for a project URL with strict
// SSRF protection, DNS IP pinning, no redirect following, and no proxy usage.

const http = require('http');
const https = require('https');
const {
  SsrfBlockedError,
  DnsResolutionError,
  resolveAndValidateTarget,
} = require('../utils/ssrfGuard');

const DEFAULT_TIMEOUT_MS = 10000;

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ECONNABORTED',
  'EACCES',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

const DNS_ERROR_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENODATA',
  'ESERVFAIL',
]);

function classifyNetworkError(error) {
  if (!error) {
    return 'request_error';
  }

  if (
    error.code === 'ETIMEDOUT' ||
    error.code === 'ESOCKETTIMEDOUT' ||
    error.name === 'TimeoutError'
  ) {
    return 'timeout';
  }

  if (DNS_ERROR_CODES.has(error.code)) {
    return 'dns_error';
  }

  if (CONNECTION_ERROR_CODES.has(error.code)) {
    return 'connection_error';
  }

  return 'request_error';
}

/**
 * Checks a single URL via HTTP/HTTPS GET without following redirects or using
 * environment-configured HTTP proxies.
 *
 * Throws SsrfBlockedError if the target URL or any resolved DNS record points
 * to localhost, private, loopback, link-local, or reserved IP ranges.
 *
 * @param {string} targetUrl
 * @param {Object} [options]
 * @param {number} [options.timeoutMs=10000]
 * @param {Function} [options.dnsLookup]
 * @param {Function} [options.httpRequest]
 * @param {Function} [options.httpsRequest]
 * @returns {Promise<{
 *   checkedAt: Date,
 *   status: 'up' | 'down',
 *   statusCode: number | null,
 *   responseTimeMs: number | null,
 *   isReachable: boolean,
 *   errorType: string | null
 * }>}
 */
async function checkWebsiteHealth(targetUrl, options = {}) {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;

  const checkedAt = new Date();

  let target;
  try {
    target = await resolveAndValidateTarget(targetUrl, options.dnsLookup);
  } catch (error) {
    if (error instanceof DnsResolutionError) {
      return {
        checkedAt,
        status: 'down',
        statusCode: null,
        responseTimeMs: null,
        isReachable: false,
        errorType: 'dns_error',
      };
    }

    // Re-throw SsrfBlockedError (and any unexpected validation error) before
    // any socket connection is attempted.
    throw error;
  }

  const isHttps = target.parsedUrl.protocol === 'https:';
  const makeRequest = isHttps
    ? options.httpsRequest || https.request
    : options.httpRequest || http.request;

  const pathWithQuery = `${target.parsedUrl.pathname || '/'}${target.parsedUrl.search || ''}`;

  // Pin socket lookup exclusively to the already-validated IP so DNS cannot
  // rebind between validation and TCP connection.
  const pinnedLookup = (_hostname, lookupOpts, callback) => {
    const cb = typeof lookupOpts === 'function' ? lookupOpts : callback;
    const wantsAll =
      typeof lookupOpts === 'object' && lookupOpts !== null && Boolean(lookupOpts.all);

    if (wantsAll) {
      return cb(null, [{ address: target.pinnedIp, family: target.family }]);
    }

    return cb(null, target.pinnedIp, target.family);
  };

  const requestOptions = {
    protocol: target.parsedUrl.protocol,
    hostname: target.hostname,
    port: target.port,
    path: pathWithQuery,
    method: 'GET',
    // Disable connection pooling so every check creates a fresh socket using
    // our pinned lookup instead of reusing an unverified connection.
    agent: false,
    lookup: pinnedLookup,
    headers: {
      'User-Agent': 'SignalStack-Monitor/1.0',
      Accept: '*/*',
    },
  };

  // For HTTPS domain targets, set TLS SNI servername so virtual hosts and
  // certificate validation match the domain while TCP connects to pinnedIp.
  if (isHttps && !target.isIpLiteral) {
    requestOptions.servername = target.hostname;
  }

  return new Promise((resolve) => {
    let settled = false;
    const startNs = process.hrtime.bigint();
    let req;
    let overallTimer;

    const finish = (result) => {
      if (settled) {
        return;
      }
      settled = true;
      if (overallTimer) {
        clearTimeout(overallTimer);
      }
      resolve(result);
    };

    const handleTimeout = () => {
      if (settled) {
        return;
      }
      // Mark settled with 'timeout' BEFORE calling req.destroy() so any
      // synchronous 'error' emitted during socket teardown cannot overwrite it.
      finish({
        checkedAt,
        status: 'down',
        statusCode: null,
        responseTimeMs: null,
        isReachable: false,
        errorType: 'timeout',
      });
      if (req && typeof req.destroy === 'function') {
        req.destroy();
      }
    };

    try {
      req = makeRequest(requestOptions, (res) => {
        const elapsedNs = process.hrtime.bigint() - startNs;
        const responseTimeMs = Math.max(0, Math.round(Number(elapsedNs) / 1e6));
        const statusCode = res.statusCode;

        // Discard response body without buffering arbitrary remote payloads.
        if (typeof res.resume === 'function') {
          res.resume();
        }
        if (typeof res.destroy === 'function') {
          res.destroy();
        }

        const isUp = typeof statusCode === 'number' && statusCode >= 200 && statusCode <= 399;

        finish({
          checkedAt,
          status: isUp ? 'up' : 'down',
          statusCode: typeof statusCode === 'number' ? statusCode : null,
          responseTimeMs,
          isReachable: true,
          errorType: isUp ? null : 'http_error',
        });
      });

      overallTimer = setTimeout(handleTimeout, timeoutMs);
      if (typeof overallTimer.unref === 'function') {
        overallTimer.unref();
      }

      if (typeof req.setTimeout === 'function') {
        req.setTimeout(timeoutMs, handleTimeout);
      }

      if (typeof req.on === 'function') {
        req.on('error', (error) => {
          finish({
            checkedAt,
            status: 'down',
            statusCode: null,
            responseTimeMs: null,
            isReachable: false,
            errorType: classifyNetworkError(error),
          });
        });
      }

      if (typeof req.end === 'function') {
        req.end();
      }
    } catch (error) {
      finish({
        checkedAt,
        status: 'down',
        statusCode: null,
        responseTimeMs: null,
        isReachable: false,
        errorType: classifyNetworkError(error),
      });
    }
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  SsrfBlockedError,
  checkWebsiteHealth,
};
