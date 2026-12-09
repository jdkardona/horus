/**
 * @module server/providers/cctv/customFrame
 * @description SSRF-safe proxy fetcher for user-added public JPEG/PNG camera
 * URLs (`/api/cctv/custom-frame?url=...`). Blocks private/loopback/metadata
 * addresses both syntactically and after DNS resolution.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import { discardBody } from '../common/http.js';
import { cctvRasterImageType } from './media.js';

const CUSTOM_FRAME_TIMEOUT_MS = 8_000;
const CUSTOM_FRAME_MAX_BYTES = 4 * 1024 * 1024;

export function isPrivateIpAddress(ip) {
  const clean = String(ip || '')
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/, '');
  if (!clean) return true;
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n)))
      return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fc') || clean.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(clean)) return true;
    if (clean.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export function parsePublicCameraUrl(raw) {
  if (typeof raw !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
    parsed.username ||
    parsed.password
  ) {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal')
  ) {
    return null;
  }
  if (net.isIP(host) && isPrivateIpAddress(host)) return null;
  return parsed;
}

export async function isResolvablePublicHost(hostname, lookup = dns.lookup) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return !isPrivateIpAddress(host);
  try {
    const records = await lookup(host, { all: true });
    if (!Array.isArray(records) || !records.length) return false;
    return records.every((rec) => !isPrivateIpAddress(rec.address));
  } catch {
    return false;
  }
}

export async function fetchSafeCustomCameraFrame(
  rawUrl,
  { fetchImpl = globalThis.fetch, lookup = dns.lookup } = {},
) {
  const parsed = parsePublicCameraUrl(rawUrl);
  if (!parsed) return { ok: false, status: 400, error: 'Invalid camera URL' };
  const isPublic = await isResolvablePublicHost(parsed.hostname, lookup);
  if (!isPublic) {
    return { ok: false, status: 403, error: 'Private host is not allowed' };
  }
  try {
    const resp = await fetchImpl(parsed.href, {
      redirect: 'manual',
      headers: {
        'User-Agent': 'gods-eye-view-cctv-proxy/1.0',
        Accept: 'image/jpeg,image/png,image/webp,image/*;q=0.8',
      },
      signal: AbortSignal.timeout(CUSTOM_FRAME_TIMEOUT_MS),
    });
    if (resp.status >= 300 && resp.status < 400) {
      await discardBody(resp);
      return { ok: false, status: 502, error: 'Redirects are not followed' };
    }
    const contentType = cctvRasterImageType(resp.headers.get('content-type'));
    if (!resp.ok || !contentType) {
      await discardBody(resp);
      return {
        ok: false,
        status: 502,
        error: `Upstream returned ${resp.status || 'non-image'}`,
      };
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > CUSTOM_FRAME_MAX_BYTES) {
      return { ok: false, status: 502, error: 'Frame size out of bounds' };
    }
    return { ok: true, status: 200, body: buf, contentType };
  } catch (error) {
    return {
      ok: false,
      status: 502,
      error: error?.message || 'Camera frame fetch failed',
    };
  }
}
