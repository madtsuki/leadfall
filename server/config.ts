import { isIP } from 'node:net';
import { availableParallelism } from 'node:os';
import { LEVELS, type Level } from './log';

/** Whether to believe a proxy about who is connecting: `auto` only when it is on a private network. */
export type TrustProxy = 'auto' | 'always' | 'never';

/** Everything that differs from one place the server runs to another. */
export interface Config {
  port: number;
  /** Folder with the built game, served next to the match server. */
  staticDir: string;
  logLevel: Level;
  /** Sites whose pages may connect, such as https://example.com. Any, when empty. */
  allowedOrigins: string[];
  trustProxy: TrustProxy;
  /** Connections from one address. */
  maxPerIp: number;
  rooms: RoomLimits;
  /** Threads that play matches. */
  matchThreads: number;
  /** UDP to browsers, through one port. Off when null. */
  udp: Udp | null;
  /** How long matches get to finish when the server is told to stop. */
  drainSeconds: number;
}
export interface RoomLimits {
  /** Rooms at once. */
  max: number;
  /** Rooms one address may have open. Everyone in a house or a school can share one, so it isn't just one or two. */
  perIp: number;
}
export interface Udp {
  port: number;
  /** The address players reach this machine at, when it doesn't know that itself. Most cloud machines don't. */
  ip: string;
}

/** Settings that can't be used, all of them at once so they can be fixed in one go. */
export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Bad settings: ${problems.join('; ')}`);
  }
}

const PORTS = 65535,
  ORIGIN = /^([a-z][a-z0-9+.-]*:\/\/[^/\s]+|null)$/;

/**
 * Reads every setting from the environment. This is the only place that does: the rest of the server is handed what it
 * needs. A setting left out or empty gets its default, and one that makes no sense stops the server from starting.
 */
export function readConfig(env: Record<string, string | undefined>): Config {
  const problems: string[] = [];
  const text = (name: string) => env[name]?.trim() ?? '';
  const whole = (name: string, usual: number, least = 1, most = Number.MAX_SAFE_INTEGER) => {
    const raw = text(name);
    if (!raw) return usual;
    const n = Number(raw);
    if (/^\d+$/.test(raw) && n >= least && n <= most) return n;
    const range = most === Number.MAX_SAFE_INTEGER ? `of at least ${least}` : `from ${least} to ${most}`;
    problems.push(`${name} must be a whole number ${range}, not "${raw}"`);
    return usual;
  };
  const choice = <T>(name: string, choices: Record<string, T>, usual: T) => {
    const raw = text(name);
    if (!raw) return usual;
    if (Object.hasOwn(choices, raw)) return choices[raw];
    problems.push(`${name} must be one of ${Object.keys(choices).join(', ')}, not "${raw}"`);
    return usual;
  };

  const allowedOrigins = text('ALLOWED_ORIGINS')
    .split(',')
    .map(o => o.trim().replace(/\/+$/, '').toLowerCase())
    .filter(Boolean);
  for (const o of allowedOrigins)
    if (!ORIGIN.test(o))
      problems.push(`ALLOWED_ORIGINS must hold sites like https://example.com, not "${o}"`);

  const udpPort = whole('UDP_PORT', 0, 0, PORTS),
    udpIp = text('UDP_IP');
  if (udpIp && !isIP(udpIp)) problems.push(`UDP_IP must be an IP address, not "${udpIp}"`);

  // Railway says how long it waits before it cuts the power. Finish just inside that.
  const host = whole('RAILWAY_DEPLOYMENT_DRAINING_SECONDS', 0, 0);

  const config: Config = {
    port: whole('PORT', 8787, 0, PORTS),
    staticDir: text('STATIC') || 'dist',
    logLevel: choice('LOG_LEVEL', Object.fromEntries(LEVELS.map(l => [l, l])), 'info'),
    allowedOrigins,
    trustProxy: choice<TrustProxy>('TRUST_PROXY', { '0': 'never', '1': 'always' }, 'auto'),
    maxPerIp: whole('MAX_PER_IP', 240),
    rooms: { max: whole('MAX_ROOMS', 500), perIp: whole('MAX_ROOMS_PER_IP', 8) },
    matchThreads: whole(
      'MATCH_THREADS',
      process.platform === 'win32' ? 2 : Math.min(8, Math.max(1, availableParallelism() - 1)),
    ),
    udp: udpPort ? { port: udpPort, ip: udpIp } : null,
    drainSeconds: whole('DRAIN_SECONDS', host > 5 ? host - 3 : 600, 0),
  };
  if (problems.length) throw new ConfigError(problems);
  return config;
}
