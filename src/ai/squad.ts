import { FLAG, ZONE } from '../sim/config';
import { clamp, copy, dist, type V3, v3 } from '../sim/math';
import type { Player, World } from '../sim/world';
import { clear, groundFor, type Perch } from './ground';
import { type Side, sideFor } from './intel';

/**
 * What a bot has been given to do:
 * - flags: `carry`, `escort` the carrier, `take` theirs, `guard` yours, `chase` whoever has yours, `fetch` a dropped one
 * - the point: `hold` it, or go `ahead` to the next
 * - domination: `hold` one of the points, which is to take it or to keep it
 * - fights between teams: `press` them, `flank`, or `anchor` a strong place
 */
export type Job =
  'carry' | 'escort' | 'take' | 'guard' | 'chase' | 'fetch' | 'hold' | 'ahead' | 'press' | 'flank' | 'anchor';
export interface Order {
  job: Job;
  at: V3;
  /** What to keep an eye on from there. */
  look?: V3;
  /** Whose flag, when it is about one. */
  flag?: number;
  since: number;
}
/** What the squad has to know of a bot. */
export interface Member {
  id: number;
  /** How well it works with others, 0 to 1. */
  wits: number;
  /** How much it would rather sit still than run in, 0 to 1. */
  patient: number;
}

/** Seconds between decisions. Any faster and it would keep changing its mind. */
const THINK = 1;
/** Metres nearer somebody else has to be to take a job over. */
const KEEP = 9;
/** Metres one would go further for work that suits it. */
const SUITS = 9;

interface Slot {
  job: Job;
  at: V3;
  look?: V3;
  flag?: number;
  /** -1 wants the restless, 1 the patient. */
  for: number;
}

/**
 * Shares out the work on one side. Orders say what to do and where, never how: each bot still fights, heals and ducks as
 * it sees fit. People on the side are left alone, but what they are already doing isn't given to anybody else.
 */
export class Squad {
  private members = new Map<number, { m: Member; at: number }>();
  private orders = new Map<number, Order>();
  private next = 0;
  private stirred = '';
  readonly side: Side;
  /** How far forward to play: 0 sits on a lead, 1 throws everything in. */
  push = 0.5;

  constructor(
    private w: World,
    private team: number,
  ) {
    this.side = sideFor(w, team);
  }

  orderFor(m: Member): Order | null {
    const { w } = this;
    this.members.set(m.id, { m, at: w.time });
    // A flag changing hands or the point moving can't wait for the next look.
    const now = `${w.flags.map(f => `${f.by}${f.away}`)}|${w.zone?.i}${w.zone?.open}|${w.posts.map(q => `${q.team}${q.by}${q.contested}`)}|${w.round}`;
    if (w.time >= this.next || now !== this.stirred || !this.orders.has(m.id)) {
      this.next = w.time + THINK;
      this.stirred = now;
      this.assign();
    }
    return this.orders.get(m.id) ?? null;
  }

  private mates() {
    return this.w.players.filter(p => p.team === this.team && p.alive);
  }
  /** How the match stands, as anybody can read off the score. */
  private mood() {
    const { w, team } = this,
      score = w.comesBack ? w.points : w.wins,
      goal = w.comesBack ? w.target : w.winsNeeded,
      best = Math.max(...score.filter((_, t) => t !== team)),
      // A lead matters more the less there is left to play for.
      late = clamp(
        Math.max((best + score[team]) / 2 / (goal || 1), w.comesBack ? 1 - w.timeLeft / 240 : 0),
        0,
        1,
      ),
      ahead = clamp((score[team] - best) / (goal || 1), -0.5, 0.5),
      up = w.players.filter(p => p.alive && p.team !== team).length / Math.max(1, w.teams - 1);
    this.push = clamp(0.5 - ahead * (0.4 + late) + (this.mates().length - up) * 0.12, 0, 1);
  }

  private assign() {
    const { w } = this;
    this.mood();
    const old = this.orders,
      people = this.mates(),
      free = people.filter(p => {
        const m = this.members.get(p.id);
        return m && w.time - m.at < 1;
      }),
      humans = people.filter(p => !free.includes(p)),
      slots = w.flags.length
        ? this.flagWork(people, humans, free)
        : w.zone
          ? this.pointWork(free)
          : w.posts.length
            ? this.postWork(humans, free, old)
            : this.fightWork(free),
      left = new Set(free);
    this.orders = new Map();
    for (const s of slots) {
      if (!left.size) break;
      let best: Player | null = null,
        low = Infinity;
      for (const p of left) {
        if (w.carried(p.id) >= 0 !== (s.job === 'carry')) continue;
        const had = old.get(p.id),
          same = had?.job === s.job && had.flag === s.flag && dist(had.at, s.at) < 14,
          cost =
            dist(p.pos, s.at) -
            (same ? KEEP : 0) -
            s.for * (this.members.get(p.id)!.m.patient - 0.5) * 2 * SUITS;
        if (cost < low) {
          low = cost;
          best = p;
        }
      }
      if (!best) continue;
      left.delete(best);
      const had = old.get(best.id);
      this.orders.set(best.id, {
        job: s.job,
        at: s.at,
        look: s.look,
        flag: s.flag,
        since: had?.job === s.job ? had.since : w.time,
      });
    }
  }

  // ---------------------------------------------------------------- flags

  private flagWork(people: Player[], humans: Player[], free: Player[]): Slot[] {
    const { w, team } = this,
      own = w.flags[team],
      size = w.players.length / w.teams,
      out: Slot[] = [],
      carrier = people.find(p => w.carried(p.id) >= 0),
      near = (at: V3, r: number) => humans.filter(h => dist(h.pos, at) < r).length;
    for (const p of free)
      if (w.carried(p.id) >= 0) out.push({ job: 'carry', at: own.home, flag: w.carried(p.id), for: 0 });
    if (own.away && own.by < 0) {
      // Two go for it if theirs are near it too: whoever gets there decides the exchange.
      const fought = this.side.news.some(n => n && w.time - n.at < 4 && dist(n.pos, own.pos) < 12);
      for (let i = near(own.pos, 8); i < (fought && size > 2 ? 2 : 1); i++)
        out.push({ job: 'fetch', at: own.pos, for: 0 });
    }
    if (own.by >= 0) {
      // Half of them after the thief, the rest still after a flag: a side that all turns back never scores.
      const many = Math.ceil((size - 1) / 2);
      const thief = w.players[own.by],
        home = w.flags[thief.team].home;
      for (let i = near(own.pos, 10); i < many; i++)
        out.push({ job: 'chase', at: i % 2 ? between(own.pos, home, 0.5) : copy(own.pos), for: -0.5 });
    }
    if (carrier && size > 2 && !(own.by >= 0))
      for (let i = near(carrier.pos, 8); i < (size > 4 ? 2 : 1); i++)
        out.push({ job: 'escort', at: carrier.pos, flag: w.carried(carrier.id), for: -0.3 });
    if (own.by < 0) {
      // Somebody sitting at home is one less attacking, so only as many as there is trouble on its way, or a lead to keep.
      const coming = this.side.news.filter(
          n => n && !n.stale && w.time - n.at < 6 && dist(n.pos, own.home) < 13,
        ).length,
        guards = clamp(
          (size > 4 ? 1 : 0) + Math.min(coming, size > 4 ? 2 : 1) + (this.push < 0.2 ? 1 : 0),
          0,
          Math.ceil(size / 2),
        );
      for (let i = near(own.home, 9); i < guards; i++) out.push({ job: 'guard', at: own.home, for: 1 });
    }
    // Everybody else attacks: the nearest stand first, and where somebody fell lately last.
    const open = w.flags
      .map((f, t) => ({ f, t }))
      .filter(({ f, t }) => t !== team && w.players[f.by]?.team !== team)
      .sort(
        (a, b) =>
          dist(a.f.pos, own.home) +
          this.side.grim(a.f.pos) * 6 -
          dist(b.f.pos, own.home) -
          this.side.grim(b.f.pos) * 6,
      );
    for (let i = 0; out.length < free.length; i++) {
      const to = open[w.teams > 2 && size > 3 ? i % Math.min(2, open.length) : 0];
      if (to) out.push({ job: 'take', at: to.f.pos, flag: to.t, for: -1 });
      else if (own.by >= 0) out.push({ job: 'chase', at: own.pos, for: -0.5 });
      else if (carrier) out.push({ job: 'escort', at: carrier.pos, for: 0 });
      else break;
    }
    return out;
  }

  // ---------------------------------------------------------------- the point

  /** Everybody on it: bots kept back to cover the ways in won more fights and fewer matches. */
  private pointWork(free: Player[]): Slot[] {
    const { w } = this,
      z = w.zone!,
      held = z.open && z.team === this.team && !z.contested,
      // The last seconds of a point are worth less than being first on the next, unless it is being lost.
      early =
        z.open && z.t < 9 && (w.arena.points?.length ?? 1) > 1
          ? Math.ceil(free.length * (z.t < 4 ? 1 : held ? 0.67 : 0.34))
          : 0;
    return free.map((_, i) =>
      i < early ? { job: 'ahead', at: w.zoneAt(1), for: -0.4 } : { job: 'hold', at: w.zoneAt(), for: 0 },
    );
  }

  // ---------------------------------------------------------------- domination

  /**
   * One at a time, whoever is best placed for a point gets it. Those that aren't theirs yet, or are being taken from
   * them, come well before sitting on one that is quiet, and spreading out comes before crowding onto the nearest.
   */
  private postWork(humans: Player[], free: Player[], old: Map<number, Order>): Slot[] {
    const { w, team } = this,
      crowd = w.posts.map(q => humans.filter(h => w.within(h, q.at, ZONE.radius + 3)).length),
      left = new Set(free),
      out: Slot[] = [];
    while (left.size) {
      let who: Player | null = null,
        which = 0,
        low = Infinity;
      for (const p of left)
        w.posts.forEach((q, i) => {
          const own = q.team === team,
            pressed = own && (q.contested || q.by >= 0),
            cost =
              dist(p.pos, q.at) +
              crowd[i] * (own ? 30 : 16) +
              (pressed ? -4 : own ? 34 : 0) -
              (old.get(p.id)?.at === q.at ? KEEP : 0);
          if (cost < low) {
            low = cost;
            who = p;
            which = i;
          }
        });
      left.delete(who!);
      crowd[which]++;
      out.push({ job: 'hold', at: w.posts[which].at, for: 0 });
    }
    return out;
  }

  // ---------------------------------------------------------------- team fights

  private fightWork(free: Player[]): Slot[] {
    const { w, side } = this;
    if (free.length < 2) return [];
    const mid = free.reduce((n, p) => v3(n.x + p.pos.x / free.length, 0, n.z + p.pos.z / free.length), v3()),
      // Where most of them were last seen.
      seen = side.news.filter(n => n && !n.stale && w.time - n.at < 7),
      focus = seen.length
        ? seen.reduce((a, b) => (dist(a!.pos, mid) < dist(b!.pos, mid) ? a : b))!.pos
        : null;
    if (!focus) return [];
    const out: Slot[] = [],
      flankers =
        free.length > 2 ? Math.round((free.length - 1) * (0.25 + 0.3 * this.push)) : +(this.push > 0.55),
      anchors = this.push < 0.35 ? Math.ceil(free.length / 2) : free.length > 3 ? 1 : 0;
    for (let i = 0; i < anchors; i++) {
      const post = this.post(between(focus, mid, 0.8), 2, 12, i, focus);
      out.push({ job: 'anchor', at: post.at, look: post.look, for: 1 });
    }
    for (let i = 0; i < flankers; i++) out.push({ job: 'flank', at: focus, for: -0.5 });
    while (out.length < free.length) out.push({ job: 'press', at: focus, for: -0.2 });
    return out;
  }

  // ---------------------------------------------------------------- places

  private posts = new Map<string, Perch[]>();
  /**
   * Somewhere to keep watch over a place from, a little way off: in cover, raised if it can be, with the place itself and
   * the ground towards the enemy in view. The `n`th best, so two never share one.
   */
  private post(about: V3, from: number, to: number, n: number, threat?: V3): { at: V3; look: V3 } {
    const { w } = this,
      g = groundFor(w.arena),
      foe = threat ?? this.threat(about),
      key = [about.x, about.z, foe.x, foe.z].map(v => Math.round(v / 3)).join();
    let list = this.posts.get(key);
    if (!list) {
      const scored = g
        .near(about, to)
        .filter((p, i) => i % 2 === 0 && dist(p, about) > from)
        .filter(p => clear(w.arena.boxes, v3(p.x, p.y + 1.5, p.z), v3(about.x, about.y + 1, about.z)))
        .map(p => ({
          p,
          score:
            (g.shows(p, between(about, foe, 0.35)) ? 1 : 0) +
            Math.min(2.5, Math.max(0, p.y - about.y)) * 0.35 -
            g.bare(p) * 1.2 -
            // Between the place and them, or beside it, rather than behind.
            dist(p, foe) / 60 +
            (clear(w.arena.boxes, v3(p.x, p.y + 0.7, p.z), v3(foe.x, foe.y + 1.5, foe.z)) ? 0 : 0.4),
        }))
        .sort((a, b) => b.score - a.score);
      list = [];
      for (const { p } of scored) if (list.length < 4 && !list.some(q => dist(p, q) < 4)) list.push(p);
      if (this.posts.size > 40) this.posts.clear();
      this.posts.set(key, list);
    }
    const p = list[n % Math.max(1, list.length)];
    return { at: p ? copy(p) : copy(about), look: between(about, foe, 0.3) };
  }
  /** Which way trouble comes from: where they were last seen, or else their end of the map. */
  private threat(about: V3): V3 {
    const { w } = this;
    let best: V3 | null = null,
      low = 30;
    for (const n of this.side.news)
      if (n && !n.stale && w.time - n.at < 5 && dist(n.pos, about) < low) {
        low = dist(n.pos, about);
        best = n.pos;
      }
    if (best) return best;
    if (w.flags.length) {
      const far = w.flags
        .filter((_, t) => t !== this.team)
        .sort((a, b) => dist(a.home, about) - dist(b.home, about));
      return far[0].home;
    }
    return w.arena.centre;
  }
}

export const between = (a: V3, b: V3, k: number) =>
  v3(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
/**
 * Where to cut off somebody running from `from` to `to`: the first place on the way that can be reached before them. A
 * flag thief is a little slower than a straight line, for the corners.
 */
export function headOff(me: V3, from: V3, to: V3): V3 {
  const way = dist(from, to);
  for (let k = 0; k <= 1; k += 0.1) {
    const at = between(from, to, k);
    if (dist(me, at) <= way * k * 1.15 + FLAG.reach) return at;
  }
  return to;
}

const made = new WeakMap<World, Squad[]>();
export function squadFor(w: World, team: number): Squad {
  let all = made.get(w);
  if (!all) made.set(w, (all = []));
  return (all[team] ??= new Squad(w, team));
}
