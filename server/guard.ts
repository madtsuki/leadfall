import { isIP } from 'node:net';

/** An address on a private network, where a host's own proxy lives. */
export function inside(ip: string) {
  const a = ip.replace(/^::ffff:/i, '').toLowerCase();
  if (isIP(a) === 4) {
    const [x, y] = a.split('.').map(Number);
    return (
      x === 10 ||
      x === 127 ||
      (x === 172 && y >= 16 && y < 32) ||
      (x === 192 && y === 168) ||
      (x === 169 && y === 254) ||
      (x === 100 && y >= 64 && y < 128)
    );
  }
  return a === '::1' || /^f[cd]/.test(a) || /^fe[89ab]/.test(a);
}

/**
 * Who a connection is from. Behind a host's proxy everyone seems to come from the same place, and the last address it
 * adds is the real one. Anyone can write that header themselves, so it only counts when a proxy is what connected.
 */
export function placeOf(socket: string, forwarded: string | undefined, trust = process.env.TRUST_PROXY) {
  const last = (forwarded ?? '').split(',').pop()!.trim(),
    believe = trust === '1' || (trust !== '0' && inside(socket));
  let ip = believe && isIP(last) ? last : socket;
  ip = ip.replace(/^::ffff:/i, '');
  // One home gets a whole block of these, so it counts as one address.
  return isIP(ip) === 6 && !inside(ip) ? block(ip) : ip;
}
function block(ip: string) {
  const [a, b = ''] = ip.split('::'),
    head = a.split(':').filter(Boolean),
    tail = b.split(':').filter(Boolean),
    gap = ip.includes('::') ? Array<string>(8 - head.length - tail.length).fill('0') : [];
  return [...head, ...gap, ...tail]
    .slice(0, 4)
    .map(x => parseInt(x, 16).toString(16))
    .join(':');
}

/** An allowance that refills, so nobody can swamp the server. */
export function meter(perSecond: number, most = perSecond * 2) {
  let left = most,
    at = performance.now();
  return () => {
    const now = performance.now();
    left = Math.min(most, left + ((now - at) / 1000) * perSecond);
    at = now;
    if (left < 1) return false;
    left--;
    return true;
  };
}

/** One line for the host's log. */
export const log = (at: string, more: object = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), at, ...more }));

/** What a page may say about a crash. Nothing about who is playing is asked for, and anything odd is cut. */
export function readReport(text: string) {
  let m: Record<string, unknown>;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (!m || typeof m !== 'object' || typeof m.error !== 'string') return null;
  const s = (v: unknown, n: number) =>
    typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').slice(0, n) : '';
  return { error: s(m.error, 1500), doing: s(m.doing, 40), browser: s(m.browser, 200) };
}
