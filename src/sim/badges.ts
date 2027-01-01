import type { WeaponId } from './config';

/** Earned by a kill and counted for one match. The order is how they are sent, so add new ones at the end. */
export const BADGES = [
  // Kills close together.
  'double',
  'triple',
  'quad',
  'frenzy',
  // Kills without dying.
  'warm',
  'redHot',
  'whiteHot',
  'molten',
  // How it was done.
  'first',
  'bullseye',
  'longShot',
  'closeCall',
  'payback',
  'quenched',
  'slider',
  'airborne',
] as const;
export type Badge = (typeof BADGES)[number];
/** Seconds between kills for them to count as one burst. */
export const BURST = 4.5;
export const RUNS: Partial<Record<number, Badge>> = { 3: 'warm', 5: 'redHot', 8: 'whiteHot', 12: 'molten' };
const LONG = 35,
  CLOSE = 15,
  STOPPED = 3;

export interface Kill {
  weapon: WeaponId;
  head: boolean;
  far: number; // metres
  burst: number; // kills in this burst, this one included
  run: number; // kills since last dying, this one included
  ended: number; // the run it put a stop to
  first: boolean; // of the match
  payback: boolean; // on whoever last killed them
  health: number;
  sliding: boolean;
  grounded: boolean;
}
export function badgesFor(k: Kill): Badge[] {
  const out: Badge[] = [];
  if (k.burst >= 2) out.push((['double', 'triple', 'quad', 'frenzy'] as const)[Math.min(k.burst, 5) - 2]);
  const run = RUNS[k.run];
  if (run) out.push(run);
  if (k.first) out.push('first');
  if (k.ended >= STOPPED) out.push('quenched');
  if (k.payback) out.push('payback');
  if (k.weapon === 'sniper' && k.head) out.push('bullseye');
  if (k.far >= LONG) out.push('longShot');
  if (k.health <= CLOSE) out.push('closeCall');
  if (k.sliding) out.push('slider');
  else if (!k.grounded) out.push('airborne');
  return out;
}
export const packBadges = (list: readonly Badge[]) =>
  list.reduce((n, b) => n | (1 << BADGES.indexOf(b)), 0) >>> 0;
export const unpackBadges = (n: number) => BADGES.filter((_, i) => n & (1 << i));
