/** What a player can become in a match that has alloys. The order is how they are sent, so add new ones at the end. */
export const ALLOYS = ['quicksilver', 'glass', 'lodestone', 'plate', 'furnace', 'mason'] as const;
export type Alloy = (typeof ALLOYS)[number];
/** Tiers in each. */
export const TIERS = 3;

/** What earns ore, and what it buys. */
export const ORE = {
  kill: 100,
  damage: 0.5, // for each point of health taken
  badge: 50,
  hold: 2, // a second on the point while it is yours
  take: 75, // for taking a point in Domination
  capture: 200,
  back: 75, // for returning your own flag
  bounty: 25, // more for a kill, for each tier they had over yours
  cost: [125, 200, 325], // the first tier, the second, the third
  most: 16383, // all that fits in what is sent
};

/** Every number that says what an alloy does. */
export const ALLOY = {
  time: 1.6, // seconds your hands are taken by it in a fight. Between lives there is no wait
  quicksilver: {
    speed: 1.06, // times as fast on foot
    slideCooldown: 0.5, // share of the usual wait between slides
    climb: 0.7, // share of the usual time to climb
    rush: 1.15, // times as fast after a kill
    rushTime: 3,
    loud: 1.5, // times as far as anyone hears the steps
  },
  glass: {
    slow: 3.8, // metres a second: crouched, or aiming
    still: 0.3,
    faint: 0.75, // how much of you goes at that pace
    gone: 0.97, // and standing still, with the third tier
    near: 5, // metres: this close nothing hides you
    far: 12, // and from here it hides as much as it can
    fade: 0.9, // seconds to go
    shown: 1.2, // seconds a shot, a blow or being hit gives you away for
    unseen: 0.12, // fainter than this and nobody is told where you are
    brittle: 1.1, // times the damage of a headshot
  },
  lodestone: { reach: 3, lead: 0.2, health: 0.2 },
  plate: { shield: [0, 20, 35, 35], weight: 2, melee: 2 },
  furnace: { cool: 1.4, rate: 1.12, freeTime: 4, glow: 2 }, // `glow`: times as long that a shot gives you away
  mason: { cost: 18, dig: 2, hp: 240, through: 0.5, own: 14, theirs: 25 }, // `own` and `theirs`: lead for digging one out
};

/** Somebody's tiers, two bits for each alloy. A plain number, so it can be copied, sent and compared as one. */
export type Build = number;
export const tierOf = (b: Build, a: Alloy) => (b >> (ALLOYS.indexOf(a) * 2)) & 3;
export const withTier = (b: Build, a: Alloy, n: number): Build => {
  const at = ALLOYS.indexOf(a) * 2;
  return (b & ~(3 << at)) | (n << at);
};
/** All the tiers somebody has. */
export const tiersIn = (b: Build) => ALLOYS.reduce((n, a) => n + tierOf(b, a), 0);
/** The ore it all took. */
export const spentOn = (b: Build) =>
  ALLOYS.reduce((n, a) => n + ORE.cost.slice(0, tierOf(b, a)).reduce((x, y) => x + y, 0), 0);
/** The one alloy somebody has all of, if any. There is never a second. */
export const masteryOf = (b: Build) => ALLOYS.find(a => tierOf(b, a) === TIERS) ?? null;

/** Why the next tier can't be had: it is full, another is already at the top, or there isn't the ore. */
export type Refusal = 'full' | 'one' | 'ore';
export function offer(b: Build, ore: number, a: Alloy): { tier: number; cost: number; no: Refusal | null } {
  const has = tierOf(b, a),
    cost = ORE.cost[has] ?? 0,
    no = has >= TIERS ? 'full' : has === TIERS - 1 && masteryOf(b) ? 'one' : ore < cost ? 'ore' : null;
  return { tier: has + 1, cost, no };
}

/** How much of someone with glass in them is left to see from `far` metres off. 1 is all. */
export function showing(veil: number, far: number) {
  const g = ALLOY.glass,
    k = Math.min(1, Math.max(0, (far - g.near) / (g.far - g.near)));
  // Nearly gone is hard to see from close by as well.
  const least = veil > g.faint ? 0.6 : 0;
  return 1 - veil * (far < 2.5 ? 0 : least + (1 - least) * k);
}
