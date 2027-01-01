import { clamp, lerp } from '../sim/math';
import type { Emote } from '../sim/emotes';

/** A point on the body: metres to the right, up, and forward of where the player stands. */
export type Spot = [x: number, y: number, z: number];

/** One moment of an emote. The spine, shoulders and hips follow from the angles. */
export interface Move {
  pelvis: Spot;
  /** Radians the back tips forward and to the right, and the shoulders turn to the left. */
  tip: number;
  side: number;
  turn: number;
  /** How far the head is pushed forward and up out of line with the back. */
  nod: [forward: number, up: number];
  hands: [left: Spot, right: Spot];
  feet: [left: Spot, right: Spot];
  /** Which way knees and elbows point. */
  knees: [left: Spot, right: Spot];
  elbows: [left: Spot, right: Spot];
  /** Radians the feet point down. */
  toes: number;
}

const TAU = Math.PI * 2;
const sin = (turns: number) => Math.sin(turns * TAU);
const FLOOR = 0.045;
/** Goes between -1 and 1 and rests at both ends: a move with a beat in it. */
const snap = (turns: number, hard = 2.5) => clamp(sin(turns) * hard, -1, 1);
/** The same again on the other side. */
const pair = (x: number, y: number, z: number): [Spot, Spot] => [
  [-x, y, z],
  [x, y, z],
];
const stand = (): Move => ({
  pelvis: [0, 0.9, 0],
  tip: 0.04,
  side: 0,
  turn: 0,
  nod: [0.03, 0],
  hands: pair(0.25, 0.9, 0.05),
  feet: pair(0.13, FLOOR, 0),
  knees: pair(0.25, 0, 1),
  elbows: pair(0.7, -0.5, -0.6),
  toes: 0,
});

const DANCES: Record<Emote, (t: number) => Move> = {
  twerk(t) {
    const m = stand();
    // Two bars of quick bounces, then one slow trip round.
    const bar = t % 6,
      slow = clamp(Math.min(bar - 4, 6 - bar) * 4, 0, 1),
      quick = Math.abs(sin(t * 1.9)),
      round = t * 0.75;
    m.pelvis = [
      lerp(0.03 * snap(t * 0.95), 0.13 * sin(round), slow),
      lerp(0.5 + 0.13 * quick, 0.55 + 0.06 * sin(round + 0.25), slow),
      lerp(-0.2 - 0.1 * quick, -0.2 + 0.11 * Math.cos(round * TAU), slow),
    ];
    m.tip = 1.12 + 0.1 * quick * (1 - slow);
    m.nod = [0.02, 0.1];
    m.feet = pair(0.27, FLOOR, 0);
    m.hands = pair(0.25, 0.47, 0.2);
    m.knees = pair(0.5, 0, 1);
    m.elbows = pair(1, 0.1, -0.3);
    return m;
  },
  floss(t) {
    const m = stand(),
      s = snap(t * 1.25, 1.6),
      // Which arm passes in front changes with every swing.
      front = snap(t * 0.625 + 0.125, 2);
    m.pelvis = [0.13 * s, 0.88, 0];
    m.side = -0.14 * s;
    m.feet = pair(0.16, FLOOR, 0);
    m.hands = [
      [-0.4 * s - 0.08, 0.98, 0.24 * front],
      [-0.4 * s + 0.08, 0.98, -0.24 * front],
    ];
    m.elbows = pair(0.3, -0.2, -0.3);
    return m;
  },
  disco(t) {
    const m = stand(),
      way = t % 8 < 4 ? 1 : -1,
      up = (snap(t * 0.9 - 0.25) + 1) / 2;
    m.pelvis = [0.09 * way * (1 - 2 * up), 0.87 + 0.02 * sin(t * 1.8), 0];
    m.side = 0.16 * way * (up * 2 - 1);
    m.turn = -0.25 * way * (up * 2 - 1);
    m.feet = pair(0.2, FLOOR, 0.02);
    m.feet[way > 0 ? 1 : 0][1] += 0.05 * Math.abs(sin(t * 0.9));
    const point: Spot = [lerp(-0.26, 0.44, up) * way, lerp(0.86, 1.86, up), lerp(0.26, 0.1, up)],
      hip: Spot = [-0.17 * way, 0.97, 0.02];
    m.hands = way > 0 ? [hip, point] : [point, hip];
    m.elbows = pair(1, 0, -0.2);
    return m;
  },
  robot(t) {
    const m = stand();
    // Holds each shape, then jerks into the next.
    const beat = t / 0.55,
      n = Math.floor(beat),
      k = clamp((beat - n) * 5, 0, 1),
      go = (list: number[]) => lerp(list[(n + list.length - 1) % list.length], list[n % list.length], k),
      left = go([1, 1, -1, -1, 1, -1]),
      right = go([-1, 1, 1, -1, -1, 1]),
      turn = go([0.5, 0.5, 0, -0.5, -0.5, 0]);
    m.turn = turn;
    m.tip = go([0.02, 0.2, 0.02, 0.02, 0.2, 0.02]);
    m.pelvis = [0, 0.87 + go([0, 0, 0.03, 0, 0, 0.03]), 0];
    const arm = (s: number, lift: number): Spot => {
      const x = s * 0.44,
        z = 0.06 * (1 - Math.abs(lift)) + 0.05;
      return [
        x * Math.cos(turn) - z * Math.sin(turn),
        1.38 + lift * 0.27,
        z * Math.cos(turn) + x * Math.sin(turn),
      ];
    };
    m.hands = [arm(-1, left), arm(1, right)];
    m.elbows = pair(1, 0, 0);
    m.feet = pair(0.15, FLOOR, 0);
    m.feet[0][1] += 0.1 * Math.max(0, turn);
    m.feet[1][1] += 0.1 * Math.max(0, -turn);
    return m;
  },
  cossack(t) {
    const m = stand(),
      s = snap(t * 1.1, 1.8),
      hop = 1 - Math.abs(s);
    m.pelvis = [0, 0.5 + 0.09 * hop, -0.05];
    m.tip = 0.06;
    const leg = (way: number, out: number): Spot => [
      way * lerp(0.1, 0.18, out),
      FLOOR + 0.06 * hop + 0.16 * out,
      lerp(0.02, 0.76, out),
    ];
    m.feet = [leg(-1, (1 - s) / 2), leg(1, (1 + s) / 2)];
    m.knees = pair(0.45, 0.3, 1);
    m.hands = [
      [0.13, m.pelvis[1] + 0.36, 0.25],
      [-0.13, m.pelvis[1] + 0.31, 0.28],
    ];
    m.elbows = pair(1, 0.1, 0.5);
    return m;
  },
  chicken(t) {
    const m = stand(),
      beat = t / 0.3,
      part = Math.floor(beat / 4) % 4,
      hit = Math.abs(sin(beat / 2));
    m.pelvis = [0, 0.88, 0];
    m.feet = pair(0.15, FLOOR, 0);
    if (part === 0) {
      // Beaks.
      m.hands = pair(0.05, 1.5 + 0.02 * hit, 0.3 + 0.06 * hit);
      m.elbows = pair(1, -0.3, 0);
    } else if (part === 1) {
      // Wings.
      m.hands = pair(0.2, 1.27, 0.07);
      m.elbows = pair(1, 1.5 * hit - 0.9, -0.1);
      m.tip = 0.14;
    } else if (part === 2) {
      // Tail feathers, all the way down.
      const low = clamp((beat % 4) / 3, 0, 1);
      m.pelvis = [0.1 * sin(beat / 2), 0.86 - 0.26 * low, -0.1];
      m.tip = 0.35;
      m.knees = pair(0.6, 0, 1);
      m.hands = pair(0.24, 1.2 - 0.26 * low, 0.05);
      m.elbows = pair(1, 0.1, -0.5);
    } else {
      // Claps.
      m.hands = pair(0.02 + 0.2 * hit, 1.36, 0.36);
      m.elbows = pair(0.8, -0.6, 0);
    }
    return m;
  },
  jacks(t) {
    const m = stand(),
      open = (1 - Math.cos(t * 1.15 * TAU)) / 2,
      a = lerp(0.22, 2.85, open),
      hop = 0.07 * Math.abs(sin(t * 1.15));
    m.pelvis = [0, 0.9 - 0.06 * open + hop, 0];
    m.feet = pair(lerp(0.07, 0.36, open), FLOOR + hop, 0);
    m.hands = pair(0.13 + 0.57 * Math.sin(a), 1.38 - 0.57 * Math.cos(a) + hop, 0.02);
    m.elbows = pair(0.5, -0.2, -0.5);
    return m;
  },
  pushups(t) {
    const m = stand(),
      // Slower and shakier with every one, then a short rest at the top and on with it.
      set = t % 16,
      tired = clamp(set / 14, 0, 1),
      count = set < 14 ? 1.05 * set - 0.022 * set * set : 0,
      up = (1 + Math.cos(count * TAU)) / 2,
      shake = tired * tired * 0.012 * sin(t * 9) * (1 - Math.abs(up * 2 - 1)),
      // Two out of every six with a hand behind the back.
      alone = clamp(3 - Math.abs((count % 6) - 4) * 3, 0, 1);
    const back = -0.78,
      reach = 1.47,
      high = lerp(0.2, 0.57, up) + shake,
      ahead = Math.sqrt(reach * reach - high * high);
    m.pelvis = [shake, lerp(0.07, high, 0.64) + 0.03, back + ahead * 0.64];
    m.tip = Math.PI / 2 - Math.asin(clamp((high - m.pelvis[1]) / 0.53, -1, 1));
    m.side = 0;
    m.nod = [0.02, 0.07];
    m.feet = pair(0.08, 0.07, back);
    const z = back + reach * 0.965;
    m.hands = [
      [lerp(-0.25, 0.02, alone), lerp(FLOOR, high + 0.06, alone), lerp(z, z - 0.42, alone)],
      [lerp(0.25, 0.12, alone), FLOOR, z],
    ];
    m.knees = pair(0, -1, 0.1);
    m.elbows = pair(0.9, 0.5, -0.8);
    m.toes = 1.15;
    return m;
  },
};

/** What an emote looks like `t` seconds in. */
export const danceAt = (e: Emote, t: number): Move => DANCES[e](t);
