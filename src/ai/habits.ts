import { clamp, type V3 } from '../sim/math';
import type { World } from '../sim/world';
import { tileNavFor } from './tileNav';

/** What a match has shown of how somebody plays on a floor that breaks. */
export interface Habit {
  /** Rounds seen. */
  rounds: number;
  /** How often they let others come to them: 0 never, 1 always. */
  waits: number;
  /** Where they usually go under the wall, and at what height, as it lies from where they start. */
  cross: V3 | null;
  /** How much those crossings are in one place: 0 all over, 1 the same every time. */
  steady: number;
}
const unknown = (): Habit => ({ rounds: 0, waits: 0.5, cross: null, steady: 0 });
interface Round {
  /** Quarter turns from their start to the first one on the map. */
  turn: number;
  first: V3 | null;
  at: number;
}
const turned = (p: V3, turns: number): V3 => {
  let { x, z } = p;
  for (let k = turns % 4; k > 0; k--) [x, z] = [-z, x];
  return { x, y: p.y, z };
};
/** How far the latest round moves what was thought before. */
const FRESH = 0.45;
/** Going under this late, or not at all, is waiting. */
const LATE = 16;
/** Crossings further apart than this have nothing in common. */
const APART = 9;

/**
 * Learns everyone's habits over a match, for bots to plan against. It only takes in a round once it is over, as somebody
 * thinking back on how they were beaten would, and starts from nothing in the next match.
 */
export class Habits {
  readonly of: Habit[];
  private now: Round[];
  private seen = -1;
  private round = 1;
  private start = 0;

  constructor(private w: World) {
    this.of = w.players.map(unknown);
    this.now = this.blank();
  }
  private blank = (): Round[] => this.w.players.map(() => ({ turn: 0, first: null, at: Infinity }));
  /** Sides change between rounds, and somebody who keeps left does it from both ends. */
  private turnOf(p: V3) {
    const cross = tileNavFor(this.w).underWall({ x: 0, y: 0, z: this.w.arena.half - 1 });
    if (!cross) return p.z > 0 ? 0 : 2;
    return p.z > 0 ? (p.x > 0 ? 0 : 1) : p.x > 0 ? 3 : 2;
  }
  /** Where somebody is likely to go under this round, or null with nothing to go on. */
  crossing(id: number): V3 | null {
    const { cross } = this.of[id];
    return cross && turned(cross, this.now[id].turn);
  }

  watch() {
    const { w } = this;
    if (w.time === this.seen) return;
    this.seen = w.time;
    if (w.round !== this.round) {
      this.learn();
      this.round = w.round;
      this.now = this.blank();
    }
    if (w.phase === 'countdown') {
      this.start = w.time;
      w.players.forEach((p, i) => (this.now[i].turn = this.turnOf(p.pos)));
    }
    if (w.phase !== 'live') return;
    const nav = tileNavFor(w);
    w.players.forEach((p, i) => {
      if (p.alive && !this.now[i].first && nav.underWall(p.pos))
        Object.assign(this.now[i], { first: turned(p.pos, 4 - this.now[i].turn), at: w.time - this.start });
    });
  }
  private learn() {
    this.now.forEach((r, i) => {
      const h = this.of[i],
        others = this.now.filter((_, k) => this.w.players[k].team !== this.w.players[i].team),
        waited = r.at > LATE || (!r.first && others.some(o => o.first));
      h.rounds++;
      // A round that ended before anyone had crossed says nothing about who would have.
      if (r.first || waited) h.waits += ((waited ? 1 : 0) - h.waits) * FRESH;
      if (!r.first) return;
      if (!h.cross) {
        h.cross = r.first;
        h.steady = 0.5;
        return;
      }
      const off = Math.hypot(r.first.x - h.cross.x, r.first.z - h.cross.z);
      h.steady += (clamp(1 - off / APART, 0, 1) - h.steady) * FRESH;
      for (const k of ['x', 'y', 'z'] as const) h.cross[k] += (r.first[k] - h.cross[k]) * FRESH;
    });
  }
}

const made = new WeakMap<World, Habits>();
/** Somebody else plays as this one from here on. Returns the habits of the one before. */
export function swapHabit(w: World, id: number, known = unknown()) {
  const h = made.get(w),
    was = h?.of[id];
  if (h) h.of[id] = known;
  return was;
}
/** Shared by every bot in the match, and gone with it. */
export function habitsFor(w: World): Habits {
  let h = made.get(w);
  if (!h) made.set(w, (h = new Habits(w)));
  return h;
}
