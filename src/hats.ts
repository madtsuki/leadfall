/** Hats are looks only: they never change what a bullet can hit, and none stands taller than a hand above the head. New
 * ones may go anywhere but first. */
export const HATS = [
  'none',
  'cap',
  'beanie',
  'hard',
  'bowler',
  'crown',
  'top',
  'cowboy',
  'bucket',
  'beret',
  'chef',
  'propeller',
  'pirate',
  'viking',
  'wizard',
  'welder',
  'phones',
  'band',
  'halo',
  'party',
  'bunny',
  'clover',
  'pumpkin',
  'santa',
] as const;
export type Hat = (typeof HATS)[number];
export const HAT_COLORS = ['ink', 'cream', 'red', 'blue', 'green', 'purple', 'pink', 'yellow'] as const;
export type HatColor = (typeof HAT_COLORS)[number];
/** Which way the front of the hat points, as the wearer sees it. */
export const HAT_WAYS = ['front', 'left', 'back', 'right'] as const;
export type HatWay = (typeof HAT_WAYS)[number];
/** Hats that look the same all the way round have no direction to choose. */
export const hasFront = (h: Hat) =>
  !['none', 'beanie', 'bowler', 'crown', 'top', 'bucket', 'chef', 'halo', 'pumpkin'].includes(h);

/** Western Easter Sunday, by the usual church calendar arithmetic. */
export function easter(year: number) {
  const a = year % 19,
    b = Math.floor(year / 100),
    c = year % 100,
    h = (19 * a + b - (b >> 2) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30,
    l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - (c % 4)) % 7,
    m = Math.floor((a + 11 * h + 22 * l) / 451),
    n = h + l - 7 * m + 114;
  return new Date(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** First and last day of each seasonal hat, for the season that starts in `year`. Months count from 0. */
const SEASONS: Partial<Record<Hat, (year: number) => [Date, Date]>> = {
  party: y => [new Date(y, 11, 29), new Date(y + 1, 0, 3)],
  bunny: y => {
    const e = easter(y);
    return [new Date(y, e.getMonth(), e.getDate() - 14), new Date(y, e.getMonth(), e.getDate() + 1)];
  },
  clover: y => [new Date(y, 2, 10), new Date(y, 2, 18)],
  pumpkin: y => [new Date(y, 9, 15), new Date(y, 10, 1)],
  santa: y => [new Date(y, 11, 1), new Date(y + 1, 0, 1)],
};
export const seasonal = (h: Hat) => h in SEASONS;

/** The last day a hat can be worn this season, or null when it is out of season. Everyday hats have no last day. */
export function lastDay(h: Hat, now: Date): Date | null {
  const s = SEASONS[h];
  if (!s) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (const y of [now.getFullYear() - 1, now.getFullYear()]) {
    const [from, to] = s(y);
    if (today >= from && today <= to) return to;
  }
  return null;
}
export const available = (now: Date) => HATS.filter(h => !seasonal(h) || lastDay(h, now));
/** A seasonal hat comes off by itself when its season ends, and is back on next year. */
export const worn = (h: Hat, now: Date): Hat => (available(now).includes(h) ? h : 'none');
