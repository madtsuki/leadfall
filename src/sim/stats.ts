import type { Badge } from './badges';
import type { WeaponId } from './config';

export interface GunStats {
  shots: number; // trigger pulls, so a shotgun blast is one
  hits: number; // pulls that hurt someone
  damage: number;
  kills: number;
}
const COUNTS = [
  'kills',
  'deaths',
  'headshots', // pulls that hit a head
  'damage', // health and shield actually taken: overkill doesn't count
  'taken',
  'healed', // costs one lead a point
  'picked',
  'dug',
  'dumped', // thrown away on purpose, whoever got it after
  'leadShot',
  'leadGuns',
  'leadWalls',
  'walls',
  'slides',
  'distance', // metres
  'held', // seconds holding the point
  'seized', // points taken in domination, by being there when they changed hands
  'captures', // flags brought home
  'returns', // of your own flag, by touching it
  'time', // seconds alive while the fight is on
] as const;
/** Kept as the best ever, not added up. */
const BESTS = ['streak', 'longest'] as const;
type Counts = Record<(typeof COUNTS)[number] | (typeof BESTS)[number], number>;
export interface Stats extends Counts {
  guns: Record<WeaponId, GunStats>;
  /** Blows struck, kept apart so that they don't count towards accuracy. */
  melee: GunStats;
  /** This match only: never added to the totals. */
  badges: Partial<Record<Badge, number>>;
}

const GUNS: WeaponId[] = ['pistol', 'smg', 'shotgun', 'sniper'];
const gun = (): GunStats => ({ shots: 0, hits: 0, damage: 0, kills: 0 });
export const newStats = (): Stats => ({
  ...(Object.fromEntries([...COUNTS, ...BESTS].map(k => [k, 0])) as Counts),
  guns: { pistol: gun(), smg: gun(), shotgun: gun(), sniper: gun() },
  melee: gun(),
  badges: {},
});

export function shotsOf(s: Stats) {
  const all = Object.values(s.guns);
  return {
    shots: all.reduce((n, g) => n + g.shots, 0),
    hits: all.reduce((n, g) => n + g.hits, 0),
  };
}

export interface Career {
  matches: number; // finished ones
  wins: number;
  bestKills: number;
  total: Stats;
}

/** Anything missing or damaged counts as zero. */
export function loadCareer(raw: string | null): Career {
  let from: Record<string, any> = {};
  try {
    from = JSON.parse(raw ?? '{}') ?? {};
  } catch {
    /* fresh start */
  }
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const total = newStats();
  for (const k of [...COUNTS, ...BESTS]) total[k] = num(from.total?.[k]);
  for (const k of ['shots', 'hits', 'damage', 'kills'] as const) {
    for (const g of GUNS) total.guns[g][k] = num(from.total?.guns?.[g]?.[k]);
    total.melee[k] = num(from.total?.melee?.[k]);
  }
  return { matches: num(from.matches), wins: num(from.wins), bestKills: num(from.bestKills), total };
}

/** Adds one match. Leaving early (`won` undefined) keeps what you did but isn't a finished match. */
export function addMatch(c: Career, s: Stats, won?: boolean) {
  if (won !== undefined) c.matches++;
  if (won) c.wins++;
  c.bestKills = Math.max(c.bestKills, s.kills);
  for (const k of COUNTS) c.total[k] += s[k];
  for (const k of BESTS) c.total[k] = Math.max(c.total[k], s[k]);
  for (const k of ['shots', 'hits', 'damage', 'kills'] as const) {
    for (const g of GUNS) c.total.guns[g][k] += s.guns[g][k];
    c.total.melee[k] += s.melee[k];
  }
}
