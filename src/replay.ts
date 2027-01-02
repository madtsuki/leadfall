import { lerp, wrapAngle } from './sim/math';
import type { Ev, Player, World } from './sim/world';

/** Seconds kept, and how often a picture of everyone is taken. */
const KEEP = 4.5,
  RATE = 1 / 60;

/** What is kept of a world: all that is seen of it, and how far it could be seen in. */
const SET = ['walls', 'tiles', 'flags', 'builds', 'hour', 'slugs', 'pickups', 'posts', 'zone'] as const;
type Scene = Pick<World, (typeof SET)[number]>;
export type Taped = Pick<World, 'time' | 'players'> & Scene;
export interface Still extends Scene {
  t: number;
  players: Player[];
}
export interface Mark {
  t: number;
  e: Ev;
}

/** A rolling record of the last few seconds: where everyone was, and everything that happened. */
export class Tape {
  private stills: Still[] = [];
  private marks: Mark[] = [];

  clear() {
    this.stills = [];
    this.marks = [];
  }
  record(w: Taped, events: Ev[]) {
    for (const e of events) this.marks.push({ t: w.time, e });
    const last = this.stills[this.stills.length - 1];
    if (last && w.time - last.t < RATE - 1e-6) return;
    this.stills.push({
      t: w.time,
      players: w.players.map(p => ({
        ...p,
        pos: { ...p.pos },
        vel: { ...p.vel },
        forge: p.forge && { ...p.forge },
        mantle: p.mantle && { ...p.mantle },
      })),
      walls: w.walls.map(q => ({ ...q })),
      tiles: w.tiles,
      flags: w.flags.map(f => ({ ...f })),
      builds: [...w.builds],
      hour: w.hour,
      slugs: w.slugs.slice(),
      pickups: w.pickups.map(q => ({ ...q })),
      posts: w.posts.map(q => ({ ...q })),
      zone: w.zone && { ...w.zone },
    });
    while (this.stills[0].t < w.time - KEEP) this.stills.shift();
    while (this.marks.length && this.marks[0].t < w.time - KEEP) this.marks.shift();
  }
  /** A piece of the record that stays put while the tape rolls on. */
  cut(from: number, to: number, by = -1): Film | null {
    let stills = this.stills.filter(s => s.t >= from && s.t <= to);
    // Online, whoever got you may have been out of sight before. It starts when they came into view.
    for (let i = stills.length - 1; i >= 0; i--)
      if (stills[i].players[by]?.hidden) {
        stills = stills.slice(i + 1);
        break;
      }
    return stills.length > 20
      ? new Film(
          stills,
          this.marks.filter(m => m.t >= stills[0].t && m.t <= to),
        )
      : null;
  }
}

export class Film {
  t: number;
  private i = 0;
  private next = 0;
  constructor(
    private stills: Still[],
    private marks: Mark[],
  ) {
    this.t = stills[0].t;
  }
  get done() {
    return this.t >= this.stills[this.stills.length - 1].t;
  }
  get tiles() {
    return this.stills[this.i].tiles;
  }
  /** The alloys everyone had then. */
  get builds() {
    return this.stills[this.i].builds;
  }
  /** This world as it stood at this moment. What the film has no record of is as it is now. */
  scene(w: World, boxes: World['boxes']): World {
    const still = this.stills[this.i],
      then = Object.create(w) as World,
      put = (k: string, value: unknown) => Object.defineProperty(then, k, { value });
    for (const k of SET) put(k, still[k]);
    put('time', this.t);
    put('boxes', boxes);
    return then;
  }
  /** Moves on, and returns what happened in between. */
  play(dt: number): Ev[] {
    this.t += dt;
    while (this.i < this.stills.length - 2 && this.stills[this.i + 1].t <= this.t) this.i++;
    const out: Ev[] = [];
    while (this.next < this.marks.length && this.marks[this.next].t <= this.t)
      out.push(this.marks[this.next++].e);
    return out;
  }
  /** Everyone at this moment, between the two nearest pictures. */
  players(): Player[] {
    const a = this.stills[this.i],
      b = this.stills[Math.min(this.i + 1, this.stills.length - 1)],
      k = b.t > a.t ? Math.min(1, Math.max(0, (this.t - a.t) / (b.t - a.t))) : 1;
    return b.players.map((q, n) => {
      const p = a.players[n];
      if (p.life !== q.life || p.hidden !== q.hidden) return q;
      return {
        ...p,
        yaw: p.yaw + wrapAngle(q.yaw - p.yaw) * k,
        pitch: lerp(p.pitch, q.pitch, k),
        pos: {
          x: lerp(p.pos.x, q.pos.x, k),
          y: lerp(p.pos.y, q.pos.y, k),
          z: lerp(p.pos.z, q.pos.z, k),
        },
      };
    });
  }
}
