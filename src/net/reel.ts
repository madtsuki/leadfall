import { Film, type Mark, type Still } from '../replay';
import { turned } from '../sim/arena';
import { DT, LEAD, TILE } from '../sim/config';
import { copy, v3 } from '../sim/math';
import { Judge, type Play, PLAY } from '../sim/plays';
import type { Ev, Player, Wall, World } from '../sim/world';
import { Reader, Writer } from './bits';
import {
  type Frame,
  packScore,
  POSE,
  readInts,
  readPoses,
  readScore,
  scoreSize,
  STEP,
  unpack,
  writeInts,
  writeOne,
  writePose,
} from './frame';
import { Puppets } from './puppet';

/** Steps between pictures: 30 a second, which played back is as smooth as it needs to be. */
const EVERY = 4,
  /** Seconds kept: the longest play there can be, and a little over. */
  KEEP = PLAY.span + PLAY.before + PLAY.after + 2.5;

/** Number, owner, place, turn, strength now and when new, and how much was dug out of it. */
type Slab = [
  id: number,
  owner: number,
  x: number,
  y: number,
  z: number,
  yaw: number,
  hp: number,
  full: number,
  mined: number,
];
interface Shot {
  frame: Frame;
  slabs: Slab[];
  tiles: Uint8Array | null;
  hour: number;
}
interface Cut {
  play: Play;
  shots: Shot[];
  marks: Mark[];
}
/** What is said of somebody's best moment before it is watched. */
export type About = Pick<Play, 'by' | 'worth' | 'kills' | 'damage' | 'deeds'>;
/** Somebody's best moment, ready to be sent. Players and teams are as the server numbers them. */
export interface Clip extends About {
  /** Number of the first picture, and how many there are. */
  n: number;
  count: number;
  hour: number;
  /** Everyone's poses and the score, packed like snapshots. */
  poses: string;
  /** What happened, in ticks from the first picture. */
  marks: [number, Ev][];
  /** The walls there were from each of these pictures on. */
  walls: [number, Slab[]][];
  /** The same for tiles, as the ones that changed. At first those are all that are not whole. */
  tiles: [number, [number, number][]][];
}
export const aboutOf = ({ by, worth, kills, damage, deeds }: About): About => ({
  by,
  worth,
  kills,
  damage,
  deeds,
});

/** What can be seen or heard of in a replay. */
const SHOWN: ReadonlySet<Ev['t']> = new Set([
  'shot',
  'swing',
  'impact',
  'hit',
  'death',
  'tile',
  'jump',
  'land',
  'slide',
  'wall',
]);

/**
 * Keeps the last few seconds of a match the way the server sends them, and holds on to everyone's best moment. Pictures
 * are never changed once taken, so a moment is kept by keeping them: nothing is packed until it is to be watched.
 */
export class Reel {
  private shots: Shot[] = [];
  private marks: Mark[] = [];
  private best: (Cut | null)[];
  private judge: Judge;

  constructor(private w: World) {
    const n = w.players.length;
    this.best = Array<Cut | null>(n).fill(null);
    this.judge = new Judge(n, p => this.keep(p));
  }
  /** Somebody new sits here. */
  forget(p: number) {
    this.judge.forget(p, this.w.time);
    this.best[p] = null;
  }
  saw(events: readonly Ev[]) {
    if (!events.length) return;
    for (const e of events) if (SHOWN.has(e.t)) this.marks.push({ t: this.w.time, e });
    this.judge.saw(this.w, events);
  }
  /** Once a step, after everything in it. */
  step(tick = Math.round(this.w.time / DT)) {
    if (tick % EVERY) return;
    const w = this.w,
      count = w.players.length,
      poses = new Int32Array(count * POSE);
    for (let i = 0; i < count; i++) writePose(poses, i, w.players[i], w.arena.half, 0);
    this.shots.push({
      frame: { n: tick / STEP, poses, score: packScore(w, tick, id => w.back[id] ?? 0) },
      slabs: this.slabs(),
      tiles: w.tiles,
      hour: w.hour,
    });
    this.judge.saw(w, []);
    if (tick % 120) return;
    const old = w.time - KEEP;
    this.shots = this.shots.filter(s => timeOf(s.frame) >= old);
    this.marks = this.marks.filter(m => m.t >= old);
  }
  /** The same list for as long as no wall changes. */
  private slabs(): Slab[] {
    const was = this.shots[this.shots.length - 1]?.slabs ?? [],
      { walls } = this.w;
    if (
      was.length === walls.length &&
      walls.every(
        (q, i) => was[i][0] === q.id && was[i][6] === Math.ceil(q.hp) && was[i][8] === tidy(q.mined),
      )
    )
      return was;
    return walls.map(q => {
      const at = q.box.turn!;
      return [
        q.id,
        q.owner,
        tidy(at.x),
        tidy(q.box.min.y),
        tidy(at.z),
        tidy(q.yaw),
        Math.ceil(q.hp),
        q.full,
        tidy(q.mined),
      ];
    });
  }
  private keep(play: Play) {
    const shots = this.shots.filter(
      s => timeOf(s.frame) >= play.from - 1e-6 && timeOf(s.frame) <= play.to + 0.02,
    );
    if (shots.length < 15) return;
    const from = timeOf(shots[0].frame),
      marks = this.marks.filter(m => m.t >= from && m.t <= play.to);
    this.best[play.by] = { play, shots, marks };
  }
  /** The match is over: who had a best moment, the best of them first. No more is recorded. */
  finish(): About[] {
    this.judge.finish(this.w.time);
    this.shots = [];
    this.marks = [];
    return this.best
      .flatMap(c => c?.play ?? [])
      .sort((a, b) => b.worth - a.worth || a.from - b.from)
      .map(aboutOf);
  }
  /** Somebody's best moment. Packing one takes a few milliseconds, so it waits until somebody wants to see it. */
  clip(by: number): Clip | null {
    const cut = this.best[by];
    return cut ? pack(cut, this.w.arena.half) : null;
  }
}

const timeOf = (f: Frame) => f.n * STEP * DT;
const tidy = (v: number) => Math.round(v * 100) / 100;
/** Two decimals are plenty to look at. */
const rounded = <T>(v: T): T =>
  JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'number' ? tidy(x) : x)));

function pack({ play, shots, marks }: Cut, half: number): Clip {
  const w = new Writer(),
    count = shots[0].frame.poses.length / POSE,
    first = shots[0].frame.n;
  let was: Frame | null = null,
    slabs: Slab[] | null = null,
    tiles: Uint8Array | null = null;
  const clip: Clip = {
    ...aboutOf(play),
    n: first,
    count: shots.length,
    hour: shots[0].hour,
    poses: '',
    marks: marks.map(({ t, e }) => [
      Math.round(t / DT) - first * STEP,
      rounded(e.t === 'death' ? { ...e, badges: [] } : e),
    ]),
    walls: [],
    tiles: [],
  };
  const none = new Int32Array(count * POSE);
  shots.forEach((s, k) => {
    const gone: number = was ? s.frame.n - was.n : 0;
    for (let i = 0; i < count; i++) writeOne(w, was?.poses ?? none, s.frame.poses, i, gone, half);
    writeInts(w, was?.score ?? null, s.frame.score);
    was = s.frame;
    if (s.slabs !== slabs) clip.walls.push([k, (slabs = s.slabs)]);
    if (s.tiles && s.tiles !== tiles) {
      const diff: [number, number][] = [];
      s.tiles.forEach((hp, i) => hp !== (tiles ? tiles[i] : TILE.hp) && diff.push([i, hp]));
      if (diff.length) clip.tiles.push([k, diff]);
      tiles = s.tiles;
    }
  });
  clip.poses = toText(w.done());
  return clip;
}

/** From the server's numbers for players and teams to those used here. */
export interface Names {
  local: (id: number) => number;
  team: (t: number) => number;
}
const SAME: Names = { local: i => i, team: t => t };

/** A clip as something to watch, in the match it is from. Throws if it makes no sense. */
export function develop(clip: Clip, w: World, names: Names = SAME): Film {
  const r = new Reader(fromText(clip.poses)),
    count = w.players.length,
    { half } = w.arena,
    who = (id: number) => (id < 0 ? -1 : names.local(id)),
    side = (t: number) => (t < 0 ? -1 : names.team(t)),
    puppets = new Puppets(),
    start = clip.n * STEP * DT,
    marks = clip.marks.map(([t, e]): Mark => ({ t: start + t * DT, e: renamed(e, who) })),
    stills: Still[] = [],
    bodies: Player[] = w.players.map(p => ({
      ...p,
      forge: null,
      mantle: null,
      vel: v3(),
      sinceShot: 9,
      hidden: false,
    })),
    walls = [...clip.walls],
    tiles = [...clip.tiles],
    /** When each wall was first seen, so that one cast in the clip rises from the ground. */
    born = new Map<number, number>();
  let was: Frame | null = null,
    up: Wall[] = [],
    floor = w.arena.tiles ? new Uint8Array(w.arena.tiles.length).fill(TILE.hp) : null,
    next = 0;
  for (let k = 0; k < Math.min(clip.count, 600); k++) {
    const n: number = clip.n + (k * EVERY) / STEP,
      poses = readPoses(r, was, n, count, half),
      frame: Frame = { n, poses, score: readInts(r, was?.score ?? null, scoreSize(w)) },
      t = timeOf(frame),
      score = readScore(frame.score, w.teams, count, w.flags.length, w.posts.length);
    was = frame;
    const builds: number[] = Array(count).fill(0);
    for (let id = 0; id < count; id++) {
      puppets.fill(bodies[names.local(id)], unpack(frame, id, half), EVERY * DT);
      builds[names.local(id)] = score.players[id].build;
    }
    for (; next < marks.length && marks[next].t <= t; next++) {
      const { e } = marks[next];
      if (e.t === 'shot') bodies[e.p].sinceShot = 0;
    }
    while (walls[0]?.[0] <= k)
      up = walls.shift()![1].map(s => {
        if (!born.has(s[0])) born.set(s[0], k ? t : start - 60);
        return wallOf(s, who(s[1]), born.get(s[0])!);
      });
    while (floor && tiles[0]?.[0] <= k) {
      floor = floor.slice();
      for (const [i, hp] of tiles.shift()![1]) floor[i] = hp;
    }
    const flags = w.flags.map(f => ({ ...f }));
    score.flags.forEach((q, team) => {
      const f = flags[names.team(team)];
      f.by = who(q.by);
      f.away = q.away;
      f.t = 0;
      f.pos = f.by >= 0 ? copy(bodies[f.by].pos) : q.away ? v3(q.x, q.y, q.z) : copy(f.home);
    });
    stills.push({
      t,
      players: bodies.map(p => ({
        ...p,
        forge: p.forge && { ...p.forge },
        mantle: p.mantle && { ...p.mantle },
      })),
      walls: up,
      tiles: floor,
      flags,
      builds,
      hour: clip.hour,
      // Not in the clip: what is still there of it has to do.
      slugs: w.slugs.filter(q => q.born <= t),
      pickups: w.pickups.filter(q => q.born <= t),
      zone: w.zone && { ...score.zone, t: 0, team: side(score.zone.team) },
      posts: w.posts.map((q, i) => {
        const s = score.posts[i];
        return { ...q, ...s, team: side(s.team), by: side(s.by) };
      }),
    });
  }
  if (stills.length < 2) throw new RangeError('nothing to show');
  return new Film(stills, marks);
}
function wallOf([id, , x, y, z, yaw, hp, full, mined]: Slab, owner: number, born: number): Wall {
  const box = turned(x, y, z, 1.2, LEAD.wallHeight, 0.16, yaw);
  box.wallId = id;
  box.max.y = y + LEAD.wallHeight * (1 - (1 - LEAD.wallLeft) * mined);
  return { id, owner, box, hp, full, yaw, born, mined };
}
function renamed(e: Ev, who: (id: number) => number): Ev {
  const out = { ...e } as Record<string, unknown>;
  for (const k of ['p', 'by', 'from', 'to']) if (typeof out[k] === 'number') out[k] = who(out[k]);
  return out as unknown as Ev;
}

function toText(b: Uint8Array) {
  let s = '';
  for (const v of b) s += String.fromCharCode(v);
  return btoa(s);
}
const fromText = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
