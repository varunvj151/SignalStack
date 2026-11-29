// src/__tests__/monitoringService.test.js
// Offline unit tests for monitoringService and SSRF protection (ssrfGuard).
//
// All DNS and HTTP/HTTPS socket operations are mocked so zero real network
// requests occur. Tests explicitly verify IP pinning, anti-DNS-rebinding,
// no redirect following, proxy env ignoring, and SSRF rejection.

const EventEmitter = require('events');
const {
  SsrfBlockedError,
  checkWebsiteHealth,
} = require('../services/monitoringService');

function createMockRequestTransport(behavior) {
  const capturedOptions = [];

  const mockTransport = jest.fn((options, onResponse) => {
    capturedOptions.push(options);
    const req = new EventEmitter();
    req.setTimeout = jest.fn((_ms, onTimeout) => {
      req._onTimeout = onTimeout;
    });
    req.destroy = jest.fn();
    req.end = jest.fn(() => {
      behavior({ req, options, onResponse });
    });
    return req;
  });

  mockTransport.capturedOptions = capturedOptions;
  return mockTransport;
}

describe('monitoringService & SSRF Protection', () => {
  const originalHttpProxy = process.env.HTTP_PROXY;
  const originalHttpsProxy = process.env.HTTPS_PROXY;

  afterEach(() => {
    if (originalHttpProxy === undefined) {
      delete process.env.HTTP_PROXY;
    } else {
      process.env.HTTP_PROXY = originalHttpProxy;
    }

    if (originalHttpsProxy === undefined) {
      delete process.env.HTTPS_PROXY;
    } else {
      process.env.HTTPS_PROXY = originalHttpsProxy;
    }
  });

  // ── Successful checks & status categorization ──────────────────────────────

  it('should return up for HTTP 200 and measure responseTimeMs', async () => {
    const dnsLookup = jest.fn().mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);

    const httpsRequest = createMockRequestTransport(({ onResponse }) => {
      setTimeout(() => {
        onResponse({ statusCode: 200, resume: jest.fn(), destroy: jest.fn() });
      }, 15);
    });

    const result = await checkWebsiteHealth('https://musifyq.netlify.app/health', {
      dnsLookup,
      httpsRequest,
    });

    expect(result.status).toBe('up');
    expect(result.statusCode).toBe(200);
    expect(result.isReachable).toBe(true);
    expect(result.errorType).toBeNull();
    expect(result.checkedAt).toBeInstanceOf(Date);
    expect(typeof result.responseTimeMs).toBe('number');
    expect(result.responseTimeMs).toBeGreaterThanOrEqual(0);
    expect(httpsRequest).toHaveBeenCalledTimes(1);
    expect(httpsRequest.capturedOptions[0].method).toBe('GET');
  });

  it('should record 3xx redirect responses directly without following redirects', async () => {
    const dnsLookup = jest.fn().mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);

    const httpsRequest = createMockRequestTransport(({ onResponse }) => {
      onResponse({
        statusCode: 302,
        headers: { location: 'http://127.0.0.1/internal-admin' },
        resume: jest.fn(),
        destroy: jest.fn(),
      });
    });

    const result = await checkWebsiteHealth('https://example.com', {
      dnsLookup,
      httpsRequest,
    });

    // Must not follow Location to 127.0.0.1 — only 1 request made and 302 recorded
    expect(httpsRequest).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('up');
    expect(result.statusCode).toBe(302);
    expect(result.isReachable).toBe(true);
    expect(result.errorType).toBeNull();
  });

  it('should return down with isReachable=true for HTTP 404 and HTTP 500 responses', async () => {
    for (const statusCode of [404, 500]) {
      const dnsLookup = jest.fn().mockResolvedValueOnce([
        { address: '93.184.216.34', family: 4 },
      ]);
      const httpsRequest = createMockRequestTransport(({ onResponse }) => {
        onResponse({ statusCode, resume: jest.fn(), destroy: jest.fn() });
      });

      const result = await checkWebsiteHealth('https://example.com', {
        dnsLookup,
        httpsRequest,
      });

      expect(result.status).toBe('down');
      expect(result.statusCode).toBe(statusCode);
      expect(result.isReachable).toBe(true);
      expect(result.errorType).toBe('http_error');
      expect(typeof result.responseTimeMs).toBe('number');
    }
  });

  // ── Network failure & timeout handling ─────────────────────────────────────

  it('should return down with errorType="timeout" when request exceeds timeoutMs', async () => {
    const dnsLookup = jest.fn().mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    // Never invokes onResponse — triggers timeout timer
    const httpsRequest = createMockRequestTransport(() => {});

    const result = await checkWebsiteHealth('https://slow.example.com', {
      timeoutMs: 25,
      dnsLookup,
      httpsRequest,
    });

    expect(result.status).toBe('down');
    expect(result.statusCode).toBeNull();
    expect(result.responseTimeMs).toBeNull();
    expect(result.isReachable).toBe(false);
    expect(result.errorType).toBe('timeout');
  });

  it('should return down with errorType="dns_error" when DNS lookup fails', async () => {
    const dnsError = Object.assign(new Error('getaddrinfo ENOTFOUND nope.invalid'), {
      code: 'ENOTFOUND',
    });
    const dnsLookup = jest.fn().mockRejectedValueOnce(dnsError);
    const httpsRequest = createMockRequestTransport(() => {});

    const result = await checkWebsiteHealth('https://nonexistent.example.invalid', {
      dnsLookup,
      httpsRequest,
    });

    expect(httpsRequest).not.toHaveBeenCalled();
    expect(result.status).toBe('down');
    expect(result.statusCode).toBeNull();
    expect(result.responseTimeMs).toBeNull();
    expect(result.isReachable).toBe(false);
    expect(result.errorType).toBe('dns_error');
  });

  it('should return down with errorType="connection_error" on ECONNREFUSED', async () => {
    const dnsLookup = jest.fn().mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
    ]);
    const httpRequest = createMockRequestTransport(({ req }) => {
      req.emit('error', Object.assign(new Error('connect ECONNREFUSED 93.184.216.34:80'), {
        code: 'ECONNREFUSED',
      }));
    });

    const result = await checkWebsiteHealth('http://example.com', {
      dnsLookup,
      httpRequest,
    });

    expect(result.status).toBe('down');
    expect(result.statusCode).toBeNull();
    expect(result.responseTimeMs).toBeNull();
    expect(result.isReachable).toBe(false);
    expect(result.errorType).toBe('connection_error');
  });

  // ── IP pinning & proxy bypass prevention ───────────────────────────────────

  it('should pin socket lookup to the validated IP (resolving DNS only once) and set TLS SNI', async () => {
    process.env.HTTP_PROXY = 'http://127.0.0.1:9999';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:9999';

    const dnsLookup = jest
      .fn()
      .mockResolvedValueOnce([
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
        { address: '93.184.216.34', family: 4 },
      ])
      // If DNS were queried a second time (rebinding attack), it would return 127.0.0.1
      .mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]);

    const httpsRequest = createMockRequestTransport(({ onResponse }) => {
      onResponse({ statusCode: 200, resume: jest.fn(), destroy: jest.fn() });
    });

    await checkWebsiteHealth('https://musifyq.netlify.app/api', {
      dnsLookup,
      httpsRequest,
    });

    // DNS must be resolved ONLY ONCE (not re-resolved by the socket)
    expect(dnsLookup).toHaveBeenCalledTimes(1);
    expect(dnsLookup).toHaveBeenCalledWith('musifyq.netlify.app', {
      all: true,
      verbatim: true,
    });

    const reqOpts = httpsRequest.capturedOptions[0];
    expect(reqOpts.agent).toBe(false);
    expect(reqOpts.hostname).toBe('musifyq.netlify.app');
    expect(reqOpts.servername).toBe('musifyq.netlify.app');
    expect(typeof reqOpts.lookup).toBe('function');

    // Verify custom lookup returns the validated pinned IP in both single and `all: true` modes
    await new Promise((resolve) => {
      reqOpts.lookup('musifyq.netlify.app', { all: true }, (err, list) => {
        expect(err).toBeNull();
        expect(list).toEqual([{ address: '93.184.216.34', family: 4 }]);
        resolve();
      });
    });

    await new Promise((resolve) => {
      reqOpts.lookup('musifyq.netlify.app', {}, (err, address, family) => {
        expect(err).toBeNull();
        expect(address).toBe('93.184.216.34');
        expect(family).toBe(4);
        resolve();
      });
    });

    // Still only 1 DNS call ever occurred
    expect(dnsLookup).toHaveBeenCalledTimes(1);
  });

  it('should accept valid literal public IP URLs without setting TLS SNI servername', async () => {
    const dnsLookup = jest.fn();
    const httpsRequest = createMockRequestTransport(({ onResponse }) => {
      onResponse({ statusCode: 200, resume: jest.fn(), destroy: jest.fn() });
    });

    const result = await checkWebsiteHealth('https://1.1.1.1/dns-query', {
      dnsLookup,
      httpsRequest,
    });

    expect(result.status).toBe('up');
    expect(dnsLookup).not.toHaveBeenCalled();
    expect(httpsRequest.capturedOptions[0].hostname).toBe('1.1.1.1');
    expect(httpsRequest.capturedOptions[0].servername).toBeUndefined();
  });

  // ── SSRF rejection tests ───────────────────────────────────────────────────

  describe('SSRF protection', () => {
    it.each([
      ['localhost', 'http://localhost:3000'],
      ['localhost with trailing dot', 'http://localhost./'],
      ['subdomain of localhost', 'http://api.localhost:5000'],
      ['GCP/internal metadata hostname', 'http://metadata.google.internal/computeMetadata/v1/'],
      ['IPv4 loopback', 'http://127.0.0.1:5000/api/health'],
      ['IPv4 loopback subnet', 'http://127.0.1.1/'],
      ['octal IPv4 loopback', 'http://0177.0.0.1/'],
      ['decimal integer IPv4 loopback', 'http://2130706433/'],
      ['RFC1918 10/8 private IP', 'http://10.0.0.5:8080'],
      ['RFC1918 172.16/12 private IP', 'http://172.16.10.4'],
      ['RFC1918 192.168/16 private IP', 'http://192.168.1.1'],
      ['AWS/cloud link-local metadata IP', 'http://169.254.169.254/latest/meta-data/'],
      ['unspecified 0.0.0.0', 'http://0.0.0.0:5000'],
      ['CGNAT 100.64/10', 'http://100.64.0.1'],
      ['IPv6 loopback', 'http://[::1]:5000'],
      ['IPv6 link-local', 'http://[fe80::1]/'],
      ['IPv6 unique-local / AWS IPv6 metadata', 'http://[fd00:ec2::254]/latest/meta-data/'],
      ['IPv4-mapped IPv6 loopback', 'http://[::ffff:127.0.0.1]/'],
      ['IPv4-mapped IPv6 metadata', 'http://[::ffff:169.254.169.254]/'],
      ['non-HTTP protocol ftp', 'ftp://example.com/file'],
      ['non-HTTP protocol file', 'file:///etc/passwd'],
    ])('should block %s (%s) before making any HTTP or DNS connection', async (_label, badUrl) => {
      const dnsLookup = jest.fn();
      const httpRequest = createMockRequestTransport(() => {});
      const httpsRequest = createMockRequestTransport(() => {});

      await expect(
        checkWebsiteHealth(badUrl, { dnsLookup, httpRequest, httpsRequest })
      ).rejects.toThrow(SsrfBlockedError);

      expect(httpRequest).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    });

    it.each([
      ['loopback IPv4', [{ address: '127.0.0.1', family: 4 }]],
      ['private 10.x IPv4', [{ address: '10.12.34.56', family: 4 }]],
      ['link-local metadata IPv4', [{ address: '169.254.169.254', family: 4 }]],
      ['IPv6 loopback', [{ address: '::1', family: 6 }]],
      ['IPv4-mapped IPv6 private', [{ address: '::ffff:192.168.1.10', family: 6 }]],
      [
        'mixed public and private DNS records',
        [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.1', family: 4 },
        ],
      ],
    ])('should block domain when DNS resolves to %s', async (_label, records) => {
      const dnsLookup = jest.fn().mockResolvedValueOnce(records);
      const httpRequest = createMockRequestTransport(() => {});
      const httpsRequest = createMockRequestTransport(() => {});

      await expect(
        checkWebsiteHealth('https://rebind.example.com', {
          dnsLookup,
          httpRequest,
          httpsRequest,
        })
      ).rejects.toThrow(SsrfBlockedError);

      expect(httpRequest).not.toHaveBeenCalled();
      expect(httpsRequest).not.toHaveBeenCalled();
    });
  });
});
