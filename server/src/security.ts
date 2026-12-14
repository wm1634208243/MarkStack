import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { HttpError } from './errors.ts';

const BLOCKED_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.google.internal.',
]);

export function securityHeaders() {
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' https: data:",
      "font-src 'self' data:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'X-DNS-Prefetch-Control': 'off',
  };
}

export function applySecurityHeaders(res: any) {
  for (const [key, value] of Object.entries(securityHeaders())) res.setHeader(key, value);
}

function ipv4ToInt(ip: string) {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function inRange(ip: string, cidr: string, bits: number) {
  const address = ipv4ToInt(ip);
  const base = ipv4ToInt(cidr);
  if (address == null || base == null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (address & mask) === (base & mask);
}

export function isBlockedAddress(address: string) {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, '');
  if (ip.includes(':')) {
    const normalized = ip.split('%')[0];
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fe80:') || normalized.startsWith('fe80')) return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
    if (normalized.startsWith('ff')) return true;
    if (normalized.startsWith('::ffff:')) return isBlockedAddress(normalized.slice(7));
    return false;
  }
  if (!isIP(ip)) return false;
  return inRange(ip, '0.0.0.0', 8)
    || inRange(ip, '10.0.0.0', 8)
    || inRange(ip, '100.64.0.0', 10)
    || inRange(ip, '127.0.0.0', 8)
    || inRange(ip, '169.254.0.0', 16)
    || inRange(ip, '172.16.0.0', 12)
    || inRange(ip, '192.0.0.0', 24)
    || inRange(ip, '192.0.2.0', 24)
    || inRange(ip, '192.168.0.0', 16)
    || inRange(ip, '198.18.0.0', 15)
    || inRange(ip, '198.51.100.0', 24)
    || inRange(ip, '203.0.113.0', 24)
    || inRange(ip, '224.0.0.0', 4)
    || ip === '255.255.255.255';
}

function blockedHostName(hostname: string) {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  if (!host || BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^\d+$/.test(host)) return true;
  return false;
}

export async function assertPublicHttpUrl(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new HttpError(400, '链接格式不正确');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new HttpError(400, '只允许检查 http 或 https 链接');
  }
  if (url.username || url.password) throw new HttpError(400, '链接里不能带账号');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (blockedHostName(hostname)) throw new HttpError(400, '不允许访问本机或内网地址');
  const addresses = isIP(hostname)
    ? [hostname]
    : (await lookup(hostname, { all: true, verbatim: true })).map((item) => item.address);
  if (addresses.length === 0 || addresses.some((address) => isBlockedAddress(address))) {
    throw new HttpError(400, '不允许访问本机、内网或元数据地址');
  }
  return url;
}

export async function safeFetch(raw: string, init: RequestInit = {}) {
  let current = await assertPublicHttpUrl(raw);
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetch(current, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
      headers: {
        'User-Agent': 'MarkStack/1.0',
        ...(init.headers || {}),
      },
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) throw new HttpError(400, '重定向缺少地址');
      current = await assertPublicHttpUrl(new URL(location, current).toString());
      continue;
    }
    return { response, finalUrl: current.toString() };
  }
  throw new HttpError(400, '重定向次数过多');
}

export function htmlToText(html: string) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_all, code) => {
      const value = Number(code);
      return Number.isFinite(value) ? String.fromCodePoint(value) : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100000);
}
