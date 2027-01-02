/** What a player can become in a match that has alloys. The order is how they are sent, so add new ones at the end. */
export const ALLOYS = ['quicksilver', 'glass', 'lodestone', 'plate', 'furnace', 'mason'] as const;
export type Alloy = (typeof ALLOYS)[number];
/** Tiers in each. */
export const TIERS = 3;

/** What earns ore, and what it buys. Kills, damage and badges are paid by `killPay`, and all of it goes through `taper`. */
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
  // Kills each player can expect in a match that pays as written above. More of them pay less each, and fewer more.
  kills: 5,
  payLeast: 0.25,
  payMost: 1.5,
};
/**
 * How many kills a match leads to, for each player in it. Read off bot matches: `simulate --alloys` shows how much of
 * everything people can buy by the end (`tree`), which is what to look at after changing any of this.
 */
export const PACE = {
  ffa: 0.62, // share of the kills that win which somebody has at the end
  team: 0.87, // share of their part of their team's
  life: 0.8, // kills for each life people have
  rounds: 0.95, // kills a round, for each player who has to fall in it
  wins: 0.65, // rounds played grow with teams to this power
  // Seconds played for each point to win with two teams, and kills a minute.
  point: { each: 3.9, rate: 1.8 },
  domination: { each: 0.7, rate: 1.3 },
  flag: { each: 47, rate: 1.1 },
  most: 2, // a minute, in any match
};
export interface Lobby {
  rules: string;
  players: number;
  teams: number;
  rounds: number; // that win
  target: number; // kills or points that win
  time: number; // seconds it may last, or Infinity
  lives: number; // each, or Infinity
}
/** Kills each player can expect. */
export function killsIn(m: Lobby) {
  const size = m.players / m.teams,
    minutes = m.time / 60;
  switch (m.rules) {
    case 'ffa':
      return Math.min(m.target * PACE.ffa, minutes * PACE.most);
    case 'kills':
      return Math.min((m.target / size) * PACE.team, m.lives * PACE.life, minutes * PACE.most);
    case 'point':
    case 'domination':
    case 'flag': {
      const { each, rate } = PACE[m.rules];
      return Math.min((m.target * each * m.teams) / 120, minutes) * rate;
    }
    default:
      return ((m.rounds * m.teams ** PACE.wins * (m.teams - 1)) / m.teams) * PACE.rounds;
  }
}
/** Times what ORE says that kills, damage and badges pay, so a match full of kills buys about as much as any other. */
export const killPay = (m: Lobby) =>
  Math.min(ORE.payMost, Math.max(ORE.payLeast, ORE.kills / Math.max(0.1, killsIn(m))));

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
/** What everything anyone can have at once costs: two tiers of each, and the third of one. */
export const TREE = spentOn(ALLOYS.reduce((b, a, i) => withTier(b, a, i ? TIERS - 1 : TIERS), 0));
/** What is left of `n` ore for somebody who has had `had` this match. It comes slower the nearer that is to everything. */
export const taper = (n: number, had: number) => n * Math.max(0, 1 - had / TREE);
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
