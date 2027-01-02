import type { Badge } from './badges';
import type { Ev, World } from './world';

/** What can make a stretch of play worth watching again, besides the badges a kill earned. */
export type Deed =
  | Badge
  | 'capture' // brought a flag home
  | 'return' // touched their own flag back
  | 'steal' // took a flag
  | 'stop' // brought down whoever had a flag
  | 'seize' // took a point
  | 'clutch' // the last of a team, and brought down everyone left
  | 'decider'; // the kill that won the match

/** Seconds of play judged together, and what is shown before the first of it and after the last. */
export const PLAY = { span: 7, before: 2, after: 1 };

const KILL = 100,
  HEAD = 15,
  /** For each point of damage, so whoever never got a kill has a best moment too. */
  DAMAGE = 0.35,
  /** Holding ground while fighting. */
  GROUND = 20,
  /** On top of a kill, when everyone else on their side is down. */
  ALONE = 30,
  /** Less than this isn't worth showing. */
  LEAST = 25;
const WORTH: Record<Deed, number> = {
  double: 30,
  triple: 60,
  quad: 100,
  frenzy: 140,
  warm: 10,
  redHot: 20,
  whiteHot: 30,
  molten: 40,
  first: 15,
  bullseye: 30,
  longShot: 30,
  closeCall: 35,
  payback: 10,
  quenched: 25,
  slider: 20,
  airborne: 25,
  capture: 130,
  return: 45,
  steal: 25,
  stop: 50,
  seize: 50,
  clutch: 120,
  decider: 40,
};
/** Already said by the number of kills. */
const COUNTED: readonly Deed[] = ['double', 'triple', 'quad', 'frenzy'];

export interface Play {
  /** Whose it is. */
  by: number;
  worth: number;
  /** From when to when, by the match's clock. */
  from: number;
  to: number;
  kills: number;
  damage: number;
  /** What else was done, the best first, each once. */
  deeds: Deed[];
}
interface Beat {
  t: number;
  worth: number;
  kill: boolean;
  damage: number;
  deeds: Deed[];
}

/**
 * Watches a match and finds everyone's best few seconds. It only looks at what has just happened, never at where
 * everyone is, so it costs next to nothing while a match is played.
 */
export class Judge {
  private beats: Beat[][];
  /** The best under way, until what comes after it has been seen too. */
  private coming: (Play | null)[];
  private top: number[];
  /** When each player last appeared: nothing from before belongs to the same play. */
  private since: number[];
  /** Kills this round by somebody on their own. */
  private alone: number[];
  private fell: { p: number; by: number; at: number } | null = null;

  constructor(
    n: number,
    /** A play is over, what comes after it included, and is the best yet of whoever made it. */
    private found: (p: Play) => void,
  ) {
    const all = <T>(v: () => T) => Array.from({ length: n }, v);
    this.beats = all(() => []);
    this.coming = all(() => null);
    this.top = all(() => 0);
    this.since = all(() => 0);
    this.alone = all(() => 0);
  }

  /** Somebody new sits here: what the last one did isn't theirs. */
  forget(p: number, now: number) {
    this.beats[p] = [];
    this.coming[p] = null;
    this.top[p] = this.alone[p] = 0;
    this.since[p] = now;
  }

  /** What just happened, in order. */
  saw(w: World, events: readonly Ev[]) {
    for (const e of events)
      switch (e.t) {
        case 'hit':
          if (e.from !== e.to && w.teamOf(e.from) !== w.teamOf(e.to)) {
            const damage = Math.min(100, e.dmg);
            this.add(w, e.from, damage * DAMAGE, [], { damage });
          }
          break;
        case 'death':
          this.death(w, e);
          break;
        case 'spawn':
          this.fresh(e.p, w.time);
          break;
        case 'post':
          for (const p of w.players)
            if (p.alive && p.team === e.team && w.within(p, w.posts[e.i].at)) this.deed(w, p.id, 'seize');
          break;
        case 'zone':
          // Fought over, it is taken again and again: that counts once.
          if (e.did === 'held')
            for (const p of w.players)
              if (p.alive && p.team === e.team && w.inZone(p) && !this.did(p.id, 'seize', w.time))
                this.deed(w, p.id, 'seize');
          break;
        case 'flag':
          if (e.did === 'scored') this.deed(w, e.by, 'capture');
          else if (e.did === 'taken') this.deed(w, e.by, 'steal');
          else if (e.did === 'back' && e.by >= 0) this.deed(w, e.by, 'return');
          else if (e.did === 'dropped' && this.fell?.p === e.by && this.fell.by !== e.by)
            this.deed(w, this.fell.by, 'stop');
          break;
        case 'phase':
          if (e.phase === 'countdown') w.players.forEach(p => this.fresh(p.id, w.time));
          else if (
            (e.phase === 'matchOver' && (w.rules === 'ffa' || w.rules === 'kills')) ||
            (e.phase === 'over' && w.wins[e.winner] >= w.winsNeeded)
          ) {
            const f = this.fell;
            if (f && f.by !== f.p && w.time - f.at < 0.05 && w.teamOf(f.by) === e.winner)
              this.deed(w, f.by, 'decider');
          }
      }
    for (let p = 0; p < this.coming.length; p++)
      if ((this.coming[p]?.to ?? Infinity) <= w.time) this.settle(p);
  }
  /** Nothing more is coming. */
  finish(now: number) {
    this.coming.forEach((c, p) => {
      if (!c) return;
      c.to = Math.min(c.to, now);
      this.settle(p);
    });
  }

  private settle(p: number) {
    const c = this.coming[p]!;
    this.coming[p] = null;
    this.top[p] = c.worth;
    this.found(c);
  }
  /** A new life, or a new round. */
  private fresh(p: number, now: number) {
    this.beats[p] = [];
    this.since[p] = now;
    this.alone[p] = 0;
  }
  private death(w: World, e: Extract<Ev, { t: 'death' }>) {
    this.fell = { p: e.p, by: e.by, at: w.time };
    if (e.by < 0 || e.by === e.p || w.teamOf(e.by) === w.teamOf(e.p)) return;
    const k = w.players[e.by],
      deeds: Deed[] = [...e.badges];
    let worth = KILL + (e.head ? HEAD : 0);
    if (
      (w.zone?.open && w.inZone(k)) ||
      w.posts.some(q => w.within(k, q.at)) ||
      w.players[e.p].team === w.zone?.team
    )
      worth += GROUND;
    if (!w.comesBack && k.alive && !w.solo) {
      const mates = w.players.some(q => q !== k && q.alive && q.team === k.team),
        foes = w.players.some(q => q.alive && q.team !== k.team);
      if (!mates) {
        worth += ALONE;
        if (++this.alone[k.id] >= 2 && !foes) deeds.push('clutch');
      }
    }
    this.add(w, e.by, worth, deeds, { kill: true });
  }
  private did(p: number, d: Deed, now: number) {
    return this.beats[p].some(b => b.t > now - PLAY.span && b.deeds.includes(d));
  }
  private deed(w: World, p: number, d: Deed) {
    this.add(w, p, 0, [d]);
  }
  private add(
    w: World,
    p: number,
    worth: number,
    deeds: Deed[],
    more: { kill?: boolean; damage?: number } = {},
  ) {
    const now = w.time,
      list = (this.beats[p] = this.beats[p].filter(b => b.t > now - PLAY.span));
    list.push({
      t: now,
      worth: worth + deeds.reduce((n, d) => n + WORTH[d], 0),
      deeds,
      kill: !!more.kill,
      damage: more.damage ?? 0,
    });
    const all = list.reduce((n, b) => n + b.worth, 0);
    if (all < LEAST || all <= this.top[p] || all <= (this.coming[p]?.worth ?? 0)) return;
    // A stray hit long before the rest is no place to begin.
    const first = list.find(b => b.deeds.length || b.kill) ?? list[0],
      early = list.find(b => b.t > first.t - 2)!;
    this.coming[p] = {
      by: p,
      worth: all,
      from: Math.max(this.since[p], early.t - PLAY.before),
      to: now + PLAY.after,
      kills: list.filter(b => b.kill).length,
      damage: Math.round(list.reduce((n, b) => n + b.damage, 0)),
      deeds: [...new Set(list.flatMap(b => b.deeds))]
        .filter(d => !COUNTED.includes(d))
        .sort((a, b) => WORTH[b] - WORTH[a]),
    };
  }
}
