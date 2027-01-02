import { isDeep } from '../sim/arena';
import { clamp, copy, dist, type V3, wrapAngle } from '../sim/math';
import type { Player, World } from '../sim/world';
import { type Ground, groundFor } from './ground';

/** The last a side knows of somebody. */
export interface News {
  pos: V3;
  vel: V3;
  at: number;
  /** Since when they have been watched without a break. */
  since: number;
  by: number;
  /** Seen, not only heard. */
  seen: boolean;
  hp: number;
  /** Somebody went there and they had left. */
  stale: boolean;
}
/** What a match has shown of how somebody plays, as far as this side saw it. */
export interface Study {
  /** How often they come after whoever got away: 0 never, 1 always. */
  chases: number;
  /** Metres they do their hitting from. */
  range: number;
  /** How much there is to go on, 0 to 1. */
  sure: number;
  /** Where they have been, by square. */
  haunts: Map<number, number>;
}

/** Nothing to go on yet. */
const unknown = (): Study => ({ chases: 0.5, range: 11, sure: 0, haunts: new Map<number, number>() });

/** Seconds until word of something gets round the side. */
const TELL = 0.6;
/** Across a square of the map that is looked over as one. */
const CELL = 4;
const FRESH = 0.3;
/** Seconds a death keeps others wary of the place. */
const GRIM = 35;

/**
 * What one side knows, and nothing it couldn't: what its bots saw and heard, where they have looked, and where they
 * fell. It is as far as they may go in guessing where somebody is.
 */
export class Side {
  readonly news: (News | null)[];
  readonly studies: Study[];
  falls: { pos: V3; at: number }[] = [];
  private looked = new Map<number, number>();
  private lost: ({ from: V3; pos: V3; gap: number; at: number } | null)[];
  private hits: number[];
  private deaths: number[];
  private ground: Ground | null;
  private cells: { key: number; at: V3; lead: boolean }[] = [];

  constructor(
    private w: World,
    readonly team: number,
  ) {
    const n = w.players.length;
    this.news = Array(n).fill(null);
    this.lost = Array(n).fill(null);
    this.hits = Array(n).fill(-1);
    this.deaths = Array(n).fill(0);
    this.studies = Array.from({ length: n }, unknown);
    this.ground = isDeep(w.arena) ? null : groundFor(w.arena);
    const seen = new Set<number>();
    for (const p of this.ground?.perches ?? []) {
      const key = this.key(p);
      if (seen.has(key)) continue;
      seen.add(key);
      this.cells.push({ key, at: p, lead: w.arena.scrap.some(s => dist(s, p) < 4) });
    }
  }
  private key(p: V3) {
    return (Math.floor(p.x / CELL) + 500) * 1000 + Math.floor(p.z / CELL) + 500;
  }

  saw(by: Player, q: Player) {
    const { w } = this,
      old = this.news[q.id],
      gone = this.lost[q.id];
    if (!old || !old.seen || w.time - old.at > 0.5) {
      // Back in sight. Did they come after whoever they had been fighting?
      if (gone && w.time - gone.at < 12 && w.time - gone.at > 1.2) {
        const came = dist(q.pos, gone.from) < gone.gap * 0.7,
          stayed = dist(q.pos, gone.pos) < 4;
        if (came || stayed) this.learn(q.id, 'chases', +came);
      }
      this.lost[q.id] = null;
      const h = this.studies[q.id].haunts,
        k = this.key(q.pos);
      h.set(k, (h.get(k) ?? 0) + 1);
    }
    this.news[q.id] = {
      pos: copy(q.pos),
      vel: copy(q.vel),
      at: w.time,
      since: old?.seen && w.time - old.at < 0.5 ? old.since : w.time,
      by: by.id,
      seen: true,
      hp: q.hp,
      stale: false,
    };
    this.lost[q.id] = { from: copy(by.pos), pos: copy(q.pos), gap: dist(by.pos, q.pos), at: w.time };
  }
  heard(by: Player, q: Player, pos: V3) {
    const old = this.news[q.id],
      { time } = this.w;
    if (old && time - old.at < (old.seen ? 1 : 0.5)) return;
    this.news[q.id] = {
      pos,
      vel: { x: 0, y: 0, z: 0 },
      at: time,
      since: time,
      by: by.id,
      seen: false,
      hp: old && time - old.at < 6 ? old.hp : 100,
      stale: false,
    };
  }
  /** Learns from being hit and from falling, which everybody notices. */
  notice(me: Player) {
    const { w } = this,
      hit = w.struck[me.id];
    if (hit && hit.at !== this.hits[me.id]) {
      this.hits[me.id] = hit.at;
      if (w.players[hit.by].team !== this.team)
        this.learn(hit.by, 'range', clamp(dist(me.pos, w.players[hit.by].pos), 1, 40));
    }
  }
  /** Once for each death on this side. */
  mourn(id: number) {
    const { w } = this;
    if (w.deaths[id] === this.deaths[id]) return;
    this.deaths[id] = w.deaths[id];
    this.falls = this.falls.filter(f => w.time - f.at < GRIM);
    this.falls.push({ pos: copy(w.players[id].pos), at: w.time });
  }
  /** Whoever went down comes back somewhere else, so what was known of them no longer holds. Everybody hears of it. */
  bury() {
    for (const { id, team } of this.w.players) {
      if (team === this.team || this.w.deaths[id] === this.deaths[id]) continue;
      this.deaths[id] = this.w.deaths[id];
      this.news[id] = this.lost[id] = null;
    }
  }
  private learn(id: number, what: 'chases' | 'range', to: number) {
    const s = this.studies[id];
    s[what] += (to - s[what]) * (what === 'range' ? 0.12 : FRESH);
    s.sure = Math.min(1, s.sure + (what === 'range' ? 0.03 : 0.25));
  }

  /** What this one knows of somebody: its own news at once, the others' once they have told it. */
  about(me: number, id: number, age = 9): News | null {
    const n = this.news[id],
      { time } = this.w;
    if (!n || time - n.at > age) return null;
    return n.by === me || time - n.since > TELL ? n : null;
  }
  /** It went to look, and nobody was there. */
  left(id: number) {
    const n = this.news[id];
    if (n) n.stale = true;
  }
  /** A new round: everybody is back at a start, and nothing seen in the last one holds. */
  forget() {
    this.news.fill(null);
    this.lost.fill(null);
    this.looked.clear();
    this.falls = [];
  }
  /** How deadly a place has been of late, 0 and up. */
  grim(p: V3) {
    let n = 0;
    for (const f of this.falls) {
      const d = dist(f.pos, p);
      if (d < 7) n += (1 - d / 7) * clamp(1 - (this.w.time - f.at) / GRIM, 0, 1);
    }
    return n;
  }

  /** Crosses off what this one has in view. */
  look(me: Player, yaw: number, wide: number) {
    const g = this.ground,
      at = g?.closest(me.pos);
    if (!g || !at) return;
    const far = Math.min(26, this.w.sight(me));
    for (const c of this.cells) {
      const dx = c.at.x - me.pos.x,
        dz = c.at.z - me.pos.z,
        d = Math.hypot(dx, dz);
      if (d > far || this.w.time - (this.looked.get(c.key) ?? -9) < 1) continue;
      if (d > 3 && Math.abs(wrapAngle(Math.atan2(-dx, -dz) - yaw)) > wide) continue;
      if (d < 3 || g.shows(at, c.at)) this.looked.set(c.key, this.w.time);
    }
  }
  /**
   * Where to look for an enemy there is no news of: somewhere they could have got to since, not looked at for a while,
   * where they like to be or where lead lies, not too far off, and not where somebody else is already heading.
   */
  search(me: Player, foe: number, others: V3[], rand: () => number, wits: number): V3 | null {
    const last = this.news[foe],
      { time } = this.w,
      { haunts } = this.studies[foe],
      most = Math.max(1, ...haunts.values());
    let best: V3 | null = null,
      top = -Infinity;
    for (const c of this.cells) {
      const d = dist(c.at, me.pos);
      if (d < 5) continue;
      const ago = clamp((time - (this.looked.get(c.key) ?? -20)) / 20, 0, 1),
        can = !last || dist(last.pos, c.at) < (time - last.at) * 5.5 + 4,
        likely = (can ? 0.5 : 0.08) + (0.35 * (haunts.get(c.key) ?? 0)) / most + (c.lead ? 0.2 : 0);
      const score =
        ago * likely * (0.3 + 0.7 * wits) +
        rand() * (0.25 + 0.4 * (1 - wits)) -
        d / 110 -
        (others.some(o => dist(o, c.at) < 9) ? 0.25 : 0);
      if (score > top) {
        top = score;
        best = c.at;
      }
    }
    return best && copy(best);
  }
}

const made = new WeakMap<World, { round: number; sides: Side[] }>();
/**
 * Somebody else plays as this one from here on. What each side had learned of the one before is no guide to them.
 * Returns that, to be given back with them should they return.
 */
export function swapStudies(w: World, id: number, known: (Study | undefined)[] = []) {
  return (made.get(w)?.sides ?? []).map((s, t) => {
    const was = s?.studies[id];
    if (s) s.studies[id] = known[t] ?? unknown();
    return was;
  });
}
export function sideFor(w: World, team: number): Side {
  let all = made.get(w);
  if (!all) made.set(w, (all = { round: w.round, sides: [] }));
  if (all.round !== w.round) {
    all.round = w.round;
    for (const s of all.sides) s?.forget();
  }
  return (all.sides[team] ??= new Side(w, team));
}
