/**
 * SSRF protection primitives for outbound federation HTTP requests.
 * Enforces HTTPS-only on port 443, blocks private/loopback/link-local/CGNAT/ULA
 * IPv4 & IPv6 literals, validates every redirect hop manually, and bounds body size.
 */

export const DEFAULT_SAFE_FETCH_TIMEOUT_MS = 8_000;
export const DEFAULT_SAFE_FETCH_MAX_BYTES = 262_144;
export const DEFAULT_SAFE_FETCH_MAX_REDIRECTS = 2;

export type UrlValidationResult =
  | { readonly ok: true; readonly url: URL }
  | { readonly ok: false; readonly error: string };

export interface SafeFetchOptions {
  readonly headers?: Record<string, string>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  readonly maxRedirects?: number;
  readonly fetchFn?: typeof fetch;
}

export interface SafeFetchResult {
  readonly ok: boolean;
  readonly status: number;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly text: string;
  readonly error?: string;
}

function parseIpv4Octets(host: string): readonly [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isBlockedIpv4(octets: readonly [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT RFC 6598)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function parseIpv6Side(side: string): number[] | null {
  if (side === '') return [];
  const rawParts = side.split(':');
  const groups: number[] = [];
  for (let i = 0; i < rawParts.length; i += 1) {
    const part = rawParts[i];
    if (part.includes('.')) {
      if (i !== rawParts.length - 1) return null;
      const ipv4 = parseIpv4Octets(part);
      if (!ipv4) return null;
      groups.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
      continue;
    }
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

function parseIpv6Hextets(bracketedHost: string): readonly number[] | null {
  if (!bracketedHost.startsWith('[') || !bracketedHost.endsWith(']')) return null;
  const inner = bracketedHost.slice(1, -1);
  if (!inner || inner.includes('%')) return null;

  const dblIdx = inner.indexOf('::');
  if (dblIdx !== -1) {
    if (inner.indexOf('::', dblIdx + 2) !== -1) return null;
    const left = parseIpv6Side(inner.slice(0, dblIdx));
    const right = parseIpv6Side(inner.slice(dblIdx + 2));
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  const full = parseIpv6Side(inner);
  if (!full || full.length !== 8) return null;
  return full;
}

function isBlockedIpv6(groups: readonly number[]): boolean {
  const allZeroPrefix6 =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0;

  if (allZeroPrefix6 && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return true; // :: and ::1
  }

  // ::ffff:0:0/96 IPv4-mapped IPv6 addresses
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return true;
  }

  // Deprecated IPv4-compatible ::/96 when embedded IPv4 is private/reserved
  if (allZeroPrefix6) {
    const mappedV4: readonly [number, number, number, number] = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ];
    if (isBlockedIpv4(mappedV4)) return true;
  }

  // fc00::/7 (covers fc00::/8 and fd00::/8 ULA)
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 (link-local)
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  // fec0::/10 (deprecated site-local)
  if ((groups[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 (multicast)
  if ((groups[0] & 0xff00) === 0xff00) return true;

  return false;
}

function isBlockedHostname(host: string): boolean {
  if (host === 'localhost') return true;
  if (host === 'local' || host.endsWith('.local')) return true;
  if (host.endsWith('.localhost')) return true;
  if (host === 'internal' || host.endsWith('.internal')) return true;
  return false;
}

/**
 * Validates that a URL is a public HTTPS URL on port 443 without credentials
 * and without private, loopback, link-local, CGNAT, or ULA IP targets.
 */
export function validatePublicHttpsUrl(rawUrl: string): UrlValidationResult {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'URL must be a non-empty string' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid URL' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// URLs are permitted' };
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: 'Credentials in URL are not permitted' };
  }

  if (parsed.port !== '' && parsed.port !== '443') {
    return { ok: false, error: `Non-443 port "${parsed.port}" is not permitted` };
  }

  const normalizedHost = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  if (!normalizedHost) {
    return { ok: false, error: 'Missing hostname' };
  }

  if (isBlockedHostname(normalizedHost)) {
    return { ok: false, error: `Private or local hostname "${normalizedHost}" is not permitted` };
  }

  if (normalizedHost.startsWith('[')) {
    const groups = parseIpv6Hextets(normalizedHost);
    if (!groups) {
      return { ok: false, error: `Invalid IPv6 literal "${normalizedHost}"` };
    }
    if (isBlockedIpv6(groups)) {
      return { ok: false, error: `Private or reserved IPv6 address "${normalizedHost}" is not permitted` };
    }
    return { ok: true, url: parsed };
  }

  const ipv4 = parseIpv4Octets(normalizedHost);
  if (ipv4 && isBlockedIpv4(ipv4)) {
    return { ok: false, error: `Private or reserved IPv4 address "${normalizedHost}" is not permitted` };
  }

  return { ok: true, url: parsed };
}

function collectLowercaseHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key.toLowerCase()] = value;
  });
  return out;
}

async function readBoundedText(
  resp: Response,
  maxBytes: number,
): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }> {
  const contentLengthHeader = resp.headers.get('content-length');
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore stream cancellation error
      }
      return { ok: false, error: `Response Content-Length (${contentLength}) exceeds maxBytes (${maxBytes})` };
    }
  }

  if (!resp.body) {
    const text = await resp.text();
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes > maxBytes) {
      return { ok: false, error: `Response body (${bytes} bytes) exceeds maxBytes (${maxBytes})` };
    }
    return { ok: true, text };
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          return { ok: false, error: `Response body exceeds maxBytes (${maxBytes})` };
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Fetches a text/JSON resource over validated public HTTPS URLs with manual redirect
 * verification, timeout enforcement, and strict response body size bounding.
 */
export async function safeFetchText(rawUrl: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SAFE_FETCH_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_SAFE_FETCH_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_SAFE_FETCH_MAX_REDIRECTS;
  const doFetch = opts.fetchFn ?? fetch;

  let currentUrl = rawUrl;
  let redirectsFollowed = 0;

  while (true) {
    const validation = validatePublicHttpsUrl(currentUrl);
    if (!validation.ok) {
      return { ok: false, status: 0, url: currentUrl, headers: {}, text: '', error: validation.error };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let resp: Response;
    try {
      resp = await doFetch(validation.url.toString(), {
        method: 'GET',
        headers: opts.headers,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, status: 0, url: validation.url.toString(), headers: {}, text: '', error: message };
    }
    clearTimeout(timer);

    const respHeaders = collectLowercaseHeaders(resp.headers);

    if (isRedirectStatus(resp.status)) {
      const location = resp.headers.get('location');
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore stream cancellation error
      }
      if (!location) {
        return {
          ok: false,
          status: resp.status,
          url: validation.url.toString(),
          headers: respHeaders,
          text: '',
          error: `Redirect (${resp.status}) missing Location header`,
        };
      }
      if (redirectsFollowed >= maxRedirects) {
        return {
          ok: false,
          status: 0,
          url: validation.url.toString(),
          headers: respHeaders,
          text: '',
          error: `Exceeded maximum redirects (${maxRedirects})`,
        };
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, validation.url).toString();
      } catch {
        return {
          ok: false,
          status: 0,
          url: validation.url.toString(),
          headers: respHeaders,
          text: '',
          error: `Invalid redirect Location "${location}"`,
        };
      }
      const nextValidation = validatePublicHttpsUrl(nextUrl);
      if (!nextValidation.ok) {
        return {
          ok: false,
          status: 0,
          url: nextUrl,
          headers: {},
          text: '',
          error: `Blocked redirect target: ${nextValidation.error}`,
        };
      }
      currentUrl = nextValidation.url.toString();
      redirectsFollowed += 1;
      continue;
    }

    if (resp.status === 304) {
      try {
        await resp.body?.cancel();
      } catch {
        // Ignore stream cancellation error
      }
      return {
        ok: true,
        status: 304,
        url: validation.url.toString(),
        headers: respHeaders,
        text: '',
      };
    }

    const bodyRes = await readBoundedText(resp, maxBytes);
    if (!bodyRes.ok) {
      return {
        ok: false,
        status: resp.status,
        url: validation.url.toString(),
        headers: respHeaders,
        text: '',
        error: bodyRes.error,
      };
    }

    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        url: validation.url.toString(),
        headers: respHeaders,
        text: bodyRes.text,
        error: `HTTP ${resp.status} fetching ${validation.url.toString()}`,
      };
    }

    return {
      ok: true,
      status: resp.status,
      url: validation.url.toString(),
      headers: respHeaders,
      text: bodyRes.text,
    };
  }
}
