import {
  type Alloy,
  ALLOY,
  ALLOYS,
  type Build,
  killPay,
  offer,
  ORE,
  type Refusal,
  showing,
  spentOn,
  taper,
  tierOf,
  tiersIn,
  withTier,
} from './alloys';
import { type Badge, badgesFor, BURST } from './badges';
import {
  facing,
  type Arena,
  type Box,
  FOUNDRY,
  isFree,
  liveBoxes,
  near,
  overlaps,
  raycast,
  depth,
  inTurn,
  type Turn,
  turned,
  type Ground,
  isDeep,
  tileOf,
  without,
} from './arena';
import {
  type Cause,
  CROUCH_SPREAD,
  CRUMBLE,
  DT,
  FFA,
  FLAG,
  FOG,
  HEADSHOT,
  HEAT,
  LEAD,
  MELEE,
  MOVE,
  POST,
  NIGHT,
  PATCH,
  ROUND,
  THIN,
  type WeaponId,
  WEAPON_ORDER,
  WEAPONS,
  TEAM,
  TILE,
  ZONE,
} from './config';
import { add, clamp, copy, dirFrom, dist, dot, len, norm, rng, sub, type V3, v3 } from './math';

import { isLow } from './emotes';
import { postsOf } from './posts';
import { newStats, type Stats } from './stats';

export interface Input {
  mx: number;
  mz: number; // strafe right, forward; length <= 1
  yaw: number;
  pitch: number;
  aim: V3; // world point under the crosshair
  jump: boolean;
  sprint: boolean;
  crouch: boolean;
  fire: boolean;
  melee: boolean;
  ads: boolean;
  heal: boolean;
  dig: boolean;
  select: WeaponId | null; // edge-triggered
  wall: boolean; // edge-triggered
  wallAimed: boolean; // where you point, instead of straight ahead
  wallTurn: number; // eighths of a turn from facing you
  melt: boolean; // edge-triggered
  dump: number; // edge-triggered; percent of your lead to throw away, 0 is none
  emote: number; // edge-triggered; 0 is none, see emotes.ts
  alloy: number; // edge-triggered; 0 is none, then one for each of ALLOYS
}
export const emptyInput = (): Input => ({
  mx: 0,
  mz: 0,
  yaw: 0,
  pitch: 0,
  aim: v3(),
  jump: false,
  sprint: false,
  crouch: false,
  fire: false,
  melee: false,
  ads: false,
  heal: false,
  dig: false,
  select: null,
  wall: false,
  wallAimed: false,
  wallTurn: 0,
  melt: false,
  dump: 0,
  emote: 0,
  alloy: 0,
});

export interface Player {
  id: number;
  team: number;
  life: number; // goes up with every spawn
  clock: number; // seconds this player has been moved for: online, that is counted per player
  safe: number; // seconds of spawn protection left
  pos: V3;
  prev: V3;
  vel: V3;
  yaw: number;
  pitch: number;
  aim: V3;
  height: number;
  grounded: boolean;
  airTime: number;
  stoodAt: number; // height of the last ground underfoot
  jumpBuf: number;
  jumpHeld: boolean;
  sprinting: boolean;
  crouching: boolean;
  ads: boolean;
  sliding: boolean;
  slideTime: number;
  slideCd: number;
  dumpCd: number;
  mantle: { t: number; dur: number; from: V3; to: V3; dir: V3; speed: number } | null;
  hp: number;
  lead: number;
  alive: boolean;
  weapon: WeaponId;
  owned: Set<WeaponId>;
  cooldown: number;
  swing: number; // seconds until the next blow, whatever gun is in hand
  swung: number; // seconds until the last one lets the hands do anything else
  readyAt: Partial<Record<WeaponId, number>>; // when, on their own clock, each holstered gun can fire again
  bloom: number;
  heat: number; // 0 to 1
  triggerHeld: boolean;
  sinceShot: number;
  forge: { weapon: WeaponId; t: number } | null;
  healing: number; // seconds held
  digging: boolean;
  digT: number;
  emote: number; // 0 is none, see emotes.ts
  infiniteLead: boolean;
  /** The alloy their hands are busy with, counted as in Input, and for how long. */
  smelt: number;
  smeltT: number;
  shield: number; // plate over the health
  helm: boolean; // the next headshot only counts as a body shot
  rush: number; // seconds of extra speed left
  stoke: number; // seconds of free shots left
  veil: number; // how much of them is see-through, 0 to 1
  exposed: number; // seconds until they can start to go
  /** Online: out of your sight, so the server hasn't said where they are. */
  hidden?: boolean;
}

export interface Slug {
  id: number;
  pos: V3;
  normal: V3;
  value: number;
  born: number;
  wallId?: number;
}
export interface Wall {
  id: number;
  owner: number;
  box: Box;
  hp: number;
  yaw: number;
  born: number;
  mined: number;
  full: number; // what `hp` was when it was new
}
export interface Pickup {
  id: number;
  pos: V3;
  vel: V3;
  value: number;
  rest: boolean;
  born: number;
  pile: number;
  /** The life that dumped it, which can't take it back until it has stepped away. Then -1. */
  not?: number;
}

/** How a kill was made, for the feed and the badges. */
export interface Finish {
  weapon: Cause;
  head: boolean;
  run: number; // the killer's kills since last dying
  badges: Badge[];
  /** Went through the floor. `by` is whoever broke it, or the one who fell. */
  fall?: boolean;
}

export type Ev =
  | { t: 'shot'; p: number; weapon: WeaponId; ends: V3[] }
  /** A blow with the gun: whether it caught someone, or else what it struck. */
  | { t: 'swing'; p: number; hit: boolean; end: V3 | null }
  /** Too little lead for a shot, which takes `need`. */
  | { t: 'dry'; p: number; need: number }
  /** Can't be made. `need` is the lead it takes, or 0 when lead isn't what is missing. */
  | { t: 'denied'; p: number; what: WeaponId | 'wall'; need: number }
  | { t: 'spawn'; p: number }
  | { t: 'impact'; pos: V3; normal: V3; lead: boolean; metal: boolean }
  | { t: 'hit'; from: number; to: number; dmg: number; head: boolean; pos: V3; dir: V3; clang: boolean }
  | ({ t: 'death'; p: number; by: number; pos: V3; dir: V3; force: number } & Finish)
  | { t: 'jump' | 'slide' | 'mantle' | 'equip' | 'forgeStart' | 'forgeCancel' | 'melt' | 'dump'; p: number }
  | { t: 'land'; p: number; speed: number }
  | { t: 'forged'; p: number; weapon: WeaponId }
  /** Another tier. `smelt` is the start of one that takes time, and `refused` is why there won't be one. */
  | { t: 'alloy'; p: number; alloy: Alloy; tier: number }
  | { t: 'smelt'; p: number }
  | { t: 'refused'; p: number; alloy: Alloy; no: Refusal }
  | { t: 'dig'; p: number; pos: V3 }
  | { t: 'pickup'; p: number; pos: V3; value: number }
  | { t: 'wall'; p: number; id: number; pos: V3 }
  | { t: 'wallGone'; id: number; pos: V3; yaw: number; mined: boolean }
  | { t: 'tile'; id: number; pos: V3 }
  | { t: 'crumble' }
  | { t: 'zone'; did: 'open' | 'held' | 'contested'; team: number }
  /** A point changed hands in domination: which, to whom, whose it was (-1 is nobody's), and who took it. */
  | { t: 'post'; i: number; team: number; from: number; by: number }
  /** `team` is whose flag it is. `by` is who did it, or -1 when it went back by itself. */
  | { t: 'flag'; did: FlagDid; team: number; by: number }
  | { t: 'phase'; phase: Phase; winner: number };
export type FlagDid = 'taken' | 'dropped' | 'back' | 'scored';

export type Phase = 'countdown' | 'live' | 'over' | 'matchOver';

export const eyeOf = (p: Player): V3 => v3(p.pos.x, p.pos.y + p.height * 0.86, p.pos.z);
export const chestOf = (p: Player): V3 => v3(p.pos.x, p.pos.y + p.height * 0.62, p.pos.z);
/** Low stances keep the whole head inside the body's height, so 1.2 m cover hides all of you. */
export const headOf = (p: Player): V3 =>
  v3(p.pos.x, p.pos.y + p.height - (p.height < 1.5 ? 0.24 : 0.18), p.pos.z);

/** How wide the body is for its health: 1 unhurt, down to 0.77 nearly dead. What you see is what can be hit. */
export const slimOf = (hp: number) => THIN.least + (1 - THIN.least) * clamp(hp / 100, 0, 1);

/** Distance along the ray where it enters a fat segment, or null. */
function rayCapsule(o: V3, d: V3, a: V3, b: V3, r: number): number | null {
  const u = sub(b, a),
    w = sub(o, a);
  const uu = dot(u, u),
    ud = dot(u, d),
    wu = dot(w, u),
    wd = dot(w, d);
  const den = uu - ud * ud;
  let s = uu < 1e-9 ? 0 : den < 1e-9 ? 0 : clamp((wu - wd * ud) / den, 0, 1);
  const t = s * ud - wd;
  if (t < 0) return null;
  s = uu < 1e-9 ? 0 : clamp(dot(sub(add(o, d, t), a), u) / uu, 0, 1);
  const c = add(a, u, s),
    p = add(o, d, t);
  const q = dist(c, p);
  return q > r ? null : Math.max(0, t - Math.sqrt(r * r - q * q));
}

export function rayPlayer(o: V3, d: V3, p: Player): { t: number; head: boolean } | null {
  const h = headOf(p);
  const th = rayCapsule(o, d, h, h, 0.23);
  const tb = rayCapsule(
    o,
    d,
    v3(p.pos.x, p.pos.y + 0.25, p.pos.z),
    v3(p.pos.x, p.pos.y + p.height - 0.5, p.pos.z),
    THIN.body * slimOf(p.hp),
  );
  if (th === null && tb === null) return null;
  // Favour the head when both are crossed: the body capsule is wider than the visible stick.
  if (th !== null && (tb === null || th <= tb + 0.12)) return { t: th, head: true };
  return { t: tb!, head: false };
}

/** How much of the height of a climb is done at `t` of it. */
export const climbUp = (t: number) => 1 - (1 - Math.min(1, t / 0.75)) ** 2;

/** Rounding must not move anything to another step: online, two machines keep the same timers to different precision. */
const SOON = 1e-5;

/** Whether a place is on a box, seen from above. */
const over = (b: Box, p: { x: number; z: number }, more = 0) =>
  p.x > b.min.x - more && p.x < b.max.x + more && p.z > b.min.z - more && p.z < b.max.z + more;

export type Rules = 'rounds' | 'ffa' | 'kills' | 'point' | 'domination' | 'flag' | 'practice';
/** The spot to hold: which one, for how long, who scores from it (-1 is nobody). */
export interface Zone {
  i: number;
  t: number;
  open: boolean;
  team: number;
  contested: boolean;
}
/** One of the points in domination. */
export interface Post {
  at: V3;
  team: number; // whose it is, or -1
  by: number; // who is taking it, or -1
  k: number; // how far they have got, 0 to 1
  contested: boolean;
}
/** What a point is called, the same for everyone. */
export const postName = (i: number) => 'ABCDE'[i];
/** A team's flag: on its stand, on somebody's back, or lying where they fell. */
export interface Flag {
  home: V3;
  pos: V3;
  by: number; // who carries it, or -1
  away: boolean; // not on its stand
  t: number; // seconds until it goes back by itself, while it lies somewhere
}
export interface WorldOptions {
  rules?: Rules;
  players?: number;
  /** How many teams, when the rules are rounds. Players are split evenly, in order. */
  teams?: number;
  /** Rounds that win the match. */
  rounds?: number;
  /** When you come back: kills or points that win, seconds until you are back, and seconds a match may last (0 is no limit). */
  target?: number;
  respawn?: number;
  time?: number;
  /** Team kills: lives each player has. 0 is no limit. */
  lives?: number;
  /** Seconds the point stays in one place. */
  stay?: number;
  /** Nobody sees further than FOG allows, or what only the camera could. */
  fog?: boolean;
  /** It gets dark as the match goes on. */
  nightfall?: boolean;
  /** Kills and objectives earn ore, and ore buys alloys. */
  alloys?: boolean;
  arena?: Arena;
}

/**
 * A stand for each team. Where a map doesn't say, it goes a few metres in front of the middle of their start, on the
 * clearest floor there.
 */
export function standsOf(a: Arena, teams: number): V3[] {
  if (a.flags && a.flags.length >= teams) return a.flags.slice(0, teams);
  const boxes = liveBoxes(a);
  return Array.from({ length: teams }, (_, t) => {
    const own = a.spawns.filter(s => s.team === t),
      mid = (k: 'x' | 'z') => own.reduce((n, s) => n + s.pos[k], 0) / own.length,
      x = mid('x'),
      z = mid('z'),
      // Inwards, and along the start line.
      ix = Math.abs(x) > Math.abs(z) ? -Math.sign(x) : 0,
      iz = ix ? 0 : -Math.sign(z);
    let best = v3(x, 0, z),
      top = -Infinity;
    for (let out = 1; out <= 8; out += 0.5)
      for (let side = -6; side <= 6; side += 0.5) {
        const q = v3(x + ix * out + iz * side, 0, z + iz * out - ix * side);
        if (!isFree(boxes, q.x, 0.01, q.z, 0.9, 1.8)) continue;
        let room = 0;
        for (let k = 0; k < 12; k++) {
          const c = (k / 6) * Math.PI;
          room += +isFree(boxes, q.x + Math.cos(c) * 1.8, 0.01, q.z + Math.sin(c) * 1.8, 0.35, 1.8);
        }
        const score = room - Math.abs(out - 4) * 0.5 - Math.abs(side) * 0.3;
        if (score <= top) continue;
        top = score;
        best = q;
      }
    return best;
  });
}

/** What online play changes about a world. Offline none of it is set. */
export interface Online {
  /** This copy decides what happens. A player's own machine only predicts, so there nobody is hurt and nothing is used up. */
  decides: boolean;
  /** Random numbers for this player's next shot, the same on both machines. */
  luck: () => () => number;
  /** An enemy as the shooter saw them, or null if they weren't there to be hit. */
  seen: (q: Player) => Player | null;
  /** What stood in the way, as the shooter saw it. */
  cover: () => Box[];
  /** The same number for a wall on both machines. */
  wallId: () => number;
}

export class World {
  online: Online | null = null;
  readonly rules: Rules;
  readonly fog: boolean;
  readonly nightfall: boolean;
  readonly alloys: boolean;
  /** What kills are worth in ore here: see `killPay`. */
  readonly killPay: number;
  /** How far the match has got as the sun has it, 0 to 1. Below 0 it has yet to be worked out. */
  hour = -1;
  private limit: number;
  readonly arena: Arena;
  players: Player[] = [];
  boxes: Box[];
  /** The map without the tiles that are gone. */
  ground: Ground;
  /** Strength left in each tile, 0 once it is gone. Replaced, never changed in place, so a replay can keep it. */
  tiles: Uint8Array | null = null;
  /** Who broke each tile, and when. */
  private broke: { by: number; at: number }[] = [];
  /** Blocks somebody has just broken, for bots to hear. */
  digs: { by: number; at: number; pos: V3 }[] = [];
  /** The floor is falling away by itself. */
  crumbling = false;
  private liveFor = 0;
  private doomed: { i: number; at: number }[] = [];
  private edge: number[][] = []; // columns still to fall, the next one last
  private span = 0; // how many there were
  slugs: Slug[] = [];
  walls: Wall[] = [];
  pickups: Pickup[] = [];
  scrapTimers: number[];
  events: Ev[] = [];
  time = 0;
  phase: Phase = 'countdown';
  phaseT = ROUND.countdown;
  /** Rounds won, by team. */
  wins: number[];
  readonly teams: number;
  /** By player. */
  kills: number[];
  deaths: number[];
  /** By player, for the whole match. */
  stats: Stats[];
  /** What each player has to spend on alloys, and what they have bought. */
  ore: number[];
  builds: Build[];
  /** Each player's last hit: who by, when, and which way the shot was going. */
  struck: ({ by: number; at: number; dir: V3 } | null)[];
  private streak: number[];
  private burst: { n: number; at: number }[];
  private nemesis: number[];
  private drawn = false; // the match has had its first kill
  timeLeft: number;
  readonly winsNeeded: number;
  readonly target: number;
  readonly respawn: number;
  /** Kills or seconds held, by team, when the rules let you come back. */
  points: number[];
  /** Lives left after this one, by player. */
  livesLeft: number[];
  /** How many each player starts with, or Infinity. */
  private readonly livesEach: number;
  zone: Zone | null = null;
  private stay: number;
  /** The points, when they play domination. */
  posts: Post[] = [];
  /** One for each team, when that is what they play for. */
  flags: Flag[] = [];
  round = 1;
  lastWinner = -1;
  rand: () => number;
  /** Seconds until each player is back. */
  back: number[] = [];
  private fallen: { pos: V3; at: number }[] = [];
  private usedAt = new Map<number, number>();
  private lives = 0;
  private nextId = 1;
  private respawnT = 0;
  /** On the practice range you get better by yourself. */
  mends = true;

  constructor(seed = 1, o: WorldOptions = {}) {
    this.rand = rng(seed);
    this.rules = o.rules ?? 'rounds';
    this.fog = !!o.fog;
    this.nightfall = !!o.nightfall;
    this.alloys = !!o.alloys;
    this.arena = o.arena ?? FOUNDRY;
    this.ground = this.arena;
    this.boxes = liveBoxes(this.arena);
    this.mendFloor();
    this.scrapTimers = this.arena.scrap.map(() => 0);
    const n = o.players ?? 2;
    this.teams = this.rules === 'ffa' ? n : (o.teams ?? 2);
    this.winsNeeded = o.rounds ?? ROUND.winsNeeded;
    this.target =
      o.target ??
      { ffa: FFA.kills, kills: TEAM.kills, point: TEAM.points, domination: POST.score, flag: FLAG.score }[
        this.rules as string
      ] ??
      0;
    this.points = Array(this.teams).fill(0);
    this.livesEach = (this.rules === 'kills' && o.lives) || Infinity;
    this.livesLeft = Array(n).fill(this.livesEach - 1);
    this.stay = o.stay ?? ZONE.stay;
    if (this.rules === 'point') this.zone = { i: 0, t: ZONE.first, open: false, team: -1, contested: false };
    if (this.rules === 'domination')
      this.posts = postsOf(this.arena, this.teams).map(at => ({
        at,
        team: -1,
        by: -1,
        k: 0,
        contested: false,
      }));
    if (this.rules === 'flag')
      this.flags = standsOf(this.arena, this.teams).map(at => ({
        home: copy(at),
        pos: copy(at),
        by: -1,
        away: false,
        t: 0,
      }));
    this.respawn = o.respawn ?? FFA.respawn;
    this.timeLeft = this.limit = (o.time ?? FFA.time) || Infinity;
    this.killPay = killPay({
      rules: this.rules,
      players: n,
      teams: this.teams,
      rounds: this.winsNeeded,
      target: this.target,
      time: this.limit,
      lives: this.livesLeft[0] + 1,
    });
    this.wins = Array(this.teams).fill(0);
    this.kills = Array(n).fill(0);
    this.deaths = Array(n).fill(0);
    this.streak = Array(n).fill(0);
    this.struck = Array(n).fill(null);
    this.burst = Array.from({ length: n }, () => ({ n: 0, at: -99 }));
    this.nemesis = Array(n).fill(-1);
    this.stats = Array.from({ length: n }, newStats);
    this.ore = Array(n).fill(this.practice ? ORE.most : 0);
    this.builds = Array(n).fill(0);
    for (let i = 0; i < n; i++) this.players.push(this.spawn(i, LEAD.start));
    if (this.practice) {
      this.phase = 'live';
      this.players[0].infiniteLead = true;
      this.players[0].lead = 999;
      this.players[1].pos = v3(0, 0, 9.5);
      this.players[1].prev = copy(this.players[1].pos);
    }
  }

  /** Practice range: no rounds, targets respawn. */
  get practice() {
    return this.rules === 'practice';
  }
  /** You come back after going down, instead of waiting for the next round. */
  get comesBack() {
    return this.rules !== 'rounds' && this.rules !== 'practice';
  }
  /** Everyone is on their own. */
  get solo() {
    return this.teams === this.kills.length;
  }
  /** Where the point is `ahead` moves from now. */
  zoneAt(ahead = 0): V3 {
    const list = this.arena.points ?? [this.arena.centre];
    return list[(this.zone!.i + ahead) % list.length];
  }
  inZone(p: Player, r = ZONE.radius) {
    return this.within(p, this.zoneAt(), r);
  }
  /** Whether somebody is in the ring around this place. */
  within(p: Player, c: V3, r = ZONE.radius) {
    return Math.hypot(p.pos.x - c.x, p.pos.z - c.z) < r;
  }
  /** Whose flag this player is carrying, or -1. */
  carried(id: number) {
    return this.flags.findIndex(f => f.by === id);
  }
  teamOf(id: number) {
    return Math.floor((id * this.teams) / this.kills.length);
  }
  enemies(p: Player) {
    return this.players.filter(q => q.team !== p.team);
  }

  /** How near limited lives are to deciding it, 0 to 1: what all but the best-off team have used up. */
  private get spent() {
    if (this.livesEach === Infinity) return 0;
    const used = Array<number>(this.teams).fill(0),
      each = (this.livesLeft.length / this.teams) * this.livesEach;
    this.livesLeft.forEach((n, i) => (used[this.teamOf(i)] += (this.livesEach - Math.max(0, n + 1)) / each));
    return (used.reduce((a, b) => a + b, 0) - Math.min(...used)) / (this.teams - 1);
  }
  /** How far the match has got, 0 to 1: by rounds won and played, or by the clock, the score or the lives. */
  private get progress() {
    if (!this.comesBack) {
      const before = Math.max(1, this.winsNeeded - 1);
      return Math.min(1, Math.max(...this.wins) / before / 2 + (this.round - 1) / before / 4);
    }
    return Math.min(
      1,
      Math.max(
        this.limit < Infinity ? 1 - this.timeLeft / this.limit : 0,
        Math.max(...this.points) / (this.target || Infinity),
        this.spent,
      ),
    );
  }
  /** Moves the sun on. It never goes back, and never jumps, except to where it is when you come in. */
  turn(dt: number) {
    if (!this.nightfall || this.practice || this.phase === 'matchOver') return;
    const to = this.progress;
    this.hour = this.hour < 0 ? to : Math.max(this.hour, Math.min(to, this.hour + NIGHT.pace * dt));
  }
  /** How dark it is, from 0 by day to 1. */
  get dark() {
    const k = clamp((this.hour - NIGHT.from) / (NIGHT.full - NIGHT.from), 0, 1);
    return this.nightfall ? k * k * (3 - 2 * k) : 0;
  }
  /** Whether alloys can be had: the match has them, and isn't over. */
  get trades() {
    return this.alloys && this.phase !== 'matchOver';
  }
  /** Whether people can be out of sight though nothing stands between. */
  get dim() {
    return this.fog || this.nightfall || this.alloys;
  }

  /** How far this player sees in the fog of war, and in the dark. */
  sight(p: Player) {
    return Math.min(this.fogSight(p), this.darkSight(p));
  }
  private fogSight(p: Player) {
    return !this.fog ? Infinity : p.ads && p.weapon === 'sniper' ? FOG.scope : FOG.far;
  }
  private darkSight(p: Player) {
    const k = this.dark;
    if (!k) return Infinity;
    return NIGHT.day * ((NIGHT.far * (p.ads && p.weapon === 'sniper' ? NIGHT.scope : 1)) / NIGHT.day) ** k;
  }
  /** Whether something hot, or a pile of lead, throws light on this player. */
  lit(p: Player) {
    const by = (at: V3) => dist(at, p.pos) < NIGHT.glow;
    return (
      this.pickups.some(q => q.pile >= 0 && by(q.pos)) ||
      this.walls.some(
        w =>
          this.time - w.born < NIGHT.wall &&
          by(v3(w.box.turn?.x ?? w.box.min.x, w.box.min.y, w.box.turn?.z ?? w.box.min.z)),
      )
    );
  }
  /** Whether `b` is near enough for `a` to make out, `more` metres allowed. What stands between them is another matter. */
  reaches(a: Player, b: Player, more = 0) {
    if (!this.dim) return true;
    const d = dist(a.pos, b.pos) - more;
    if (b.veil && this.glimpse(a, b, d) < ALLOY.glass.unseen) return false;
    if (b.sinceShot < FOG.shown * (this.tier(b, 'furnace') ? ALLOY.furnace.glow : 1)) return true;
    // Light shows through the dark, but not through fog.
    return d < this.sight(a) || (d < this.fogSight(a) && this.lit(b));
  }
  /** How much of `b` there is for `a` to see, 1 being all: glass hides people from the other side. */
  glimpse(a: Player, b: Player, far = dist(a.pos, b.pos)) {
    return !b.veil || a.team === b.team ? 1 : showing(b.veil, far);
  }
  /**
   * Whether any of these people can make this one out. Any part of them showing is enough.
   */
  spotted(eyes: Player[], q: Player) {
    if (!this.dim || this.flags.some(f => f.by === q.id)) return true;
    const parts = [headOf(q), chestOf(q), v3(q.pos.x, q.pos.y + 0.2, q.pos.z)];
    return eyes.some(p => {
      if (p.team === q.team) return true;
      if (!this.reaches(p, q)) return false;
      if (!this.fog) return true;
      const eye = eyeOf(p);
      return parts.some(at => !raycast(this.boxes, eye, norm(sub(at, eye)), dist(at, eye)));
    });
  }

  /**
   * Starts mid-match are scored, not random: away from enemies and out of their sight, not where someone just died or
   * appeared, but not so far off that you spend the match walking. Teams lean towards their own, but never onto the
   * point. With flags you come back at your own end, but not on top of the stand.
   */
  private openSpawn(id: number) {
    let best = 0,
      top = -Infinity;
    const team = this.teamOf(id),
      list = this.arena.open ?? this.arena.spawns,
      foes = this.players.filter(q => q.alive && q.team !== team),
      mates = this.players.filter(q => q.alive && q.team === team && q.id !== id);
    list.forEach((s, i) => {
      let score = this.rand() * 120 - 500 * clamp(1 - (this.time - (this.usedAt.get(i) ?? -9)) / 3, 0, 1);
      let near = Infinity;
      const eye = v3(s.pos.x, s.pos.y + 1.5, s.pos.z);
      for (const q of foes) {
        const d = dist(q.pos, s.pos);
        near = Math.min(near, d);
        if (d < 45 && !raycast(this.boxes, eye, norm(sub(eyeOf(q), eye)), dist(eyeOf(q), eye))) score -= 450;
      }
      if (foes.length) score -= Math.max(0, 20 - near) * 60 + Math.max(0, near - 32) * 12;
      if (mates.length) score -= Math.max(0, Math.min(...mates.map(q => dist(q.pos, s.pos))) - 12) * 6;
      if (this.zone)
        for (const k of this.zone.t < 6 ? [0, 1] : [0]) if (dist(this.zoneAt(k), s.pos) < 13) score -= 500;
      for (const q of this.posts) if (dist(q.at, s.pos) < 11) score -= 500;
      if (this.flags.length) {
        const own = dist(this.flags[team].home, s.pos);
        score -= Math.max(0, own - 9) * 25 + Math.max(0, 4 - own) * 60;
        if (this.flags.some((f, t) => t !== team && dist(f.home, s.pos) < own)) score -= 4000;
      }
      for (const f of this.fallen)
        if (dist(f.pos, s.pos) < 9) score -= 300 * clamp(1 - (this.time - f.at) / 7, 0, 1);
      // Somebody built a wall here.
      if (!isFree(this.boxes, s.pos.x, s.pos.y + 0.01, s.pos.z, MOVE.halfWidth, MOVE.stand)) score -= 1e5;
      if (score > top) {
        top = score;
        best = i;
      }
    });
    this.usedAt.set(best, this.time);
    return list[best];
  }

  private spawn(id: number, lead: number): Player {
    const team = this.teamOf(id);
    const s =
      this.rules === 'ffa' || (this.comesBack && this.players.length > id)
        ? this.openSpawn(id)
        : this.arena.spawns.filter(q => q.team === (team + this.round - 1) % this.teams)[
            id - (team * this.kills.length) / this.teams
          ];
    return {
      id,
      team,
      life: ++this.lives,
      clock: 0,
      safe: 0,
      pos: copy(s.pos),
      prev: copy(s.pos),
      vel: v3(),
      yaw: s.yaw,
      pitch: 0,
      aim: v3(),
      height: MOVE.stand,
      grounded: true,
      airTime: 0,
      stoodAt: s.pos.y,
      jumpBuf: 0,
      jumpHeld: false,
      sprinting: false,
      crouching: false,
      ads: false,
      sliding: false,
      slideTime: 0,
      slideCd: 0,
      dumpCd: 0,
      mantle: null,
      hp: 100,
      lead,
      alive: true,
      weapon: 'pistol',
      owned: new Set<WeaponId>(['pistol']),
      cooldown: 0,
      swing: 0,
      swung: 0,
      readyAt: {},
      bloom: 0,
      heat: 0,
      triggerHeld: false,
      sinceShot: 9,
      forge: null,
      healing: 0,
      digging: false,
      digT: 0,
      emote: 0,
      infiniteLead: false,
      smelt: 0,
      smeltT: 0,
      shield: 0,
      helm: this.tier(id, 'plate') >= 3,
      rush: 0,
      stoke: 0,
      veil: 0,
      exposed: 0,
    };
  }

  private setPhase(phase: Phase, t: number, winner = -1) {
    this.phase = phase;
    this.phaseT = t;
    this.events.push({ t: 'phase', phase, winner });
  }

  private nextRound() {
    const lead = this.players.map(p =>
      p.team === this.lastWinner
        ? LEAD.winnerBase + Math.min(LEAD.winnerCarryMax, Math.floor(p.lead))
        : LEAD.loserStart,
    );
    // Teams move one start round each time, so over a match no team keeps the better one.
    this.round++;
    this.players = lead.map((l, i) => this.spawn(i, l));
    this.slugs = [];
    this.walls = [];
    this.pickups = [];
    this.mendFloor();
    this.rebuild();
    this.scrapTimers.fill(0);
    this.setPhase('countdown', ROUND.countdown);
  }

  /** Kills or points decide it; when time runs out the leader wins, and a tie plays on until someone scores. */
  private stepOpen(dt: number) {
    if (this.phase === 'countdown') {
      if ((this.phaseT -= dt) <= 0) this.setPhase('live', 0);
      return;
    }
    if (this.phase !== 'live') return;
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    this.players.forEach((p, i) => {
      if (p.alive || (this.back[i] -= dt) > 0) return;
      this.players[i] = this.spawn(i, LEAD.start);
      this.players[i].safe = this.flags.length ? FLAG.safe : FFA.safe;
      this.events.push({ t: 'spawn', p: i });
    });
    this.fallen = this.fallen.filter(f => this.time - f.at < 7);
    this.pickups = this.pickups.filter(q => q.pile >= 0 || this.time - q.born < FFA.leftovers);
    if (this.zone) this.stepZone(this.zone, dt);
    this.stepPosts(dt);
    this.stepFlags(dt);
    // Without lives a team is out, however well it was doing.
    let points = this.points;
    if (this.rules === 'kills') {
      const left = new Set(this.players.filter(p => p.alive || this.livesLeft[p.id] >= 0).map(p => p.team));
      if (left.size === 1) return this.setPhase('matchOver', 0, [...left][0]);
      if (left.size) points = points.map((n, t) => (left.has(t) ? n : -1));
    }
    const top = Math.max(...points),
      lead = points.filter(k => k === top).length;
    // Points come in for everyone at once in domination, so there a tie can be at the target too.
    if ((top >= this.target && (lead === 1 || !this.posts.length)) || (this.timeLeft <= 0 && lead === 1))
      this.setPhase('matchOver', 0, points.indexOf(top));
  }
  /**
   * A team alone on the point scores a point a second. With two teams anyone else in there stops it. With more, somebody
   * nearly always is in there, so it goes to whoever has the most people on it, and stays theirs until outnumbered.
   */
  private stepZone(z: Zone, dt: number) {
    if ((z.t -= dt) <= 0) {
      if (z.open) z.i = (z.i + 1) % (this.arena.points?.length ?? 1);
      z.open = true;
      z.t = this.stay;
      z.team = -1;
      z.contested = false;
      this.events.push({ t: 'zone', did: 'open', team: -1 });
    }
    if (!z.open) return;
    const inside = this.players.filter(p => p.alive && this.inZone(p)),
      count = Array<number>(this.teams).fill(0);
    for (const p of inside) count[p.team]++;
    const most = Math.max(...count),
      top =
        count.filter(n => n === most).length === 1
          ? count.indexOf(most)
          : most && count[z.team] === most
            ? z.team
            : -1,
      team = this.teams > 2 || most === inside.length ? top : -1,
      stuck = inside.length > 0 && team < 0;
    if (stuck && !z.contested) this.events.push({ t: 'zone', did: 'contested', team: -1 });
    else if (team >= 0 && team !== z.team) this.events.push({ t: 'zone', did: 'held', team });
    z.contested = stuck;
    z.team = team;
    if (team < 0) return;
    this.points[team] += dt;
    for (const p of inside)
      if (p.team === team) {
        this.stats[p.id].held += dt;
        this.earn(p.id, ORE.hold * dt);
      }
  }
  /**
   * Every point a team holds scores a point a second, whether or not anyone is there. A team alone on one takes it, over
   * whatever another had begun. With two teams there nothing moves, and left alone it goes back to how it was.
   */
  private stepPosts(dt: number) {
    this.posts.forEach((q, i) => {
      const inside = this.players.filter(p => p.alive && this.within(p, q.at)),
        team = inside[0]?.team ?? -1;
      q.contested = inside.some(p => p.team !== team);
      if (!q.contested) {
        const step = (dt / POST.take) * clamp(1 + POST.more * (inside.length - 1), 1, POST.most);
        if (team < 0 || team === q.team || (q.by >= 0 && q.by !== team)) {
          q.k = Math.max(0, q.k - step);
          if (!q.k) q.by = -1;
        } else {
          q.by = team;
          q.k += step;
        }
        if (q.k >= 1) {
          this.events.push({ t: 'post', i, team, from: q.team, by: inside[0].id });
          Object.assign(q, { team, by: -1, k: 0 });
          for (const p of inside) {
            this.stats[p.id].seized++;
            this.earn(p.id, ORE.take);
          }
        }
      }
      if (q.team < 0) return;
      this.points[q.team] += dt;
      for (const p of inside)
        if (p.team === q.team) {
          this.stats[p.id].held += dt;
          this.earn(p.id, ORE.hold * dt);
        }
    });
  }
  /**
   * Touching another team's flag takes it, one at a time. Yours goes straight back to its stand if you touch it where
   * it lies. Bringing one home only counts while your own is on its stand.
   */
  private stepFlags(dt: number) {
    const at = (p: Player, q: V3) =>
      Math.hypot(p.pos.x - q.x, p.pos.z - q.z) < FLAG.reach && Math.abs(p.pos.y - q.y) < 1.9;
    const say = (did: FlagDid, team: number, by: number) => this.events.push({ t: 'flag', did, team, by });
    this.flags.forEach((f, team) => {
      if (f.by >= 0) {
        f.pos = copy(this.players[f.by].pos);
        return;
      }
      // Two sides reaching it in the same step: its own team has it.
      const near = this.players.filter(p => p.alive && at(p, f.pos)),
        own = near.find(p => p.team === team);
      if (f.away && (own || (f.t -= dt) <= 0)) {
        this.putBack(f);
        if (own) {
          this.stats[own.id].returns++;
          this.earn(own.id, ORE.back);
        }
        say('back', team, own?.id ?? -1);
        return;
      }
      const taker = near.find(p => p.team !== team && this.carried(p.id) < 0);
      if (!taker) return;
      f.by = taker.id;
      f.away = true;
      f.pos = copy(taker.pos);
      say('taken', team, taker.id);
    });
    this.flags.forEach((f, team) => {
      if (f.by < 0) return;
      const p = this.players[f.by],
        own = this.flags[p.team];
      if (own.away || !at(p, own.home)) return;
      this.points[p.team]++;
      this.stats[p.id].captures++;
      this.earn(p.id, ORE.capture);
      this.putBack(f);
      say('scored', team, p.id);
    });
  }
  private putBack(f: Flag) {
    Object.assign(f, { pos: copy(f.home), by: -1, away: false, t: 0 });
  }
  /** Where a carrier falls the flag stays, on the floor under them. A lead wall there may not last, so it doesn't count. */
  private dropFlag(p: Player) {
    const team = this.carried(p.id);
    if (team < 0) return;
    const f = this.flags[team],
      down = raycast(this.arena.boxes, v3(p.pos.x, p.pos.y + 0.5, p.pos.z), v3(0, -1, 0), 20);
    f.by = -1;
    f.t = FLAG.back;
    f.pos = v3(p.pos.x, down ? p.pos.y + 0.5 - down.t : 0, p.pos.z);
    this.events.push({ t: 'flag', did: 'dropped', team, by: p.id });
  }
  /** Seconds until this player is back. */
  backIn(id: number) {
    return this.players[id].alive ? 0 : Math.max(0, this.back[id] ?? 0);
  }
  /** Nothing left to come back with. */
  outOf(id: number) {
    return !this.players[id].alive && this.livesLeft[id] < 0;
  }
  /** Nobody on this team is in it any more, or will be before the round is over. */
  teamOut(team: number) {
    return this.players.every(p => p.team !== team || (!p.alive && (!this.comesBack || this.outOf(p.id))));
  }

  step(inputs: Input[], dt = DT) {
    this.open(dt);
    for (const p of this.players) {
      p.prev = copy(p.pos);
      this.act(p, inputs[p.id], dt);
    }
    this.close(dt);
  }
  /** The parts of a step, for a server whose players' inputs arrive unevenly: `open`, any number of `act`, `close`. */
  open(dt = DT) {
    this.time += dt;
    this.turn(dt);
    if (this.tiles && (this.practice || this.comesBack) && !isDeep(this.arena)) this.patch();
    if (this.practice) this.stepPractice(dt);
    else if (this.comesBack) this.stepOpen(dt);
    else if (this.phase === 'live') this.stepFloor(dt);
    else if (this.phase !== 'matchOver') {
      this.phaseT -= dt;
      if (this.phaseT <= 0) {
        if (this.phase === 'countdown') this.setPhase('live', 0);
        else if (this.wins[this.lastWinner] >= this.winsNeeded)
          this.setPhase('matchOver', 0, this.lastWinner);
        else this.nextRound();
      }
    }
  }
  act(p: Player, inp: Input, dt = DT, frozen = this.phase === 'countdown') {
    if (p.alive) this.stepPlayer(p, inp, dt, frozen);
    else if (inp.alloy) this.choose(p, inp.alloy);
  }
  close(dt = DT) {
    this.stepApart(dt);
    if (this.phase === 'live')
      for (const p of this.players) {
        if (!p.alive) continue;
        const s = this.stats[p.id];
        s.time += dt;
        s.distance += Math.hypot(p.pos.x - p.prev.x, p.pos.z - p.prev.z);
      }
    this.stepPickups(dt);
  }

  /** Bodies can't share a spot. They ease apart instead of blocking, so nobody can be pinned in a doorway. */
  private stepApart(dt: number) {
    for (let i = 0; i < this.players.length; i++)
      for (let j = i + 1; j < this.players.length; j++) this.part(this.players[i], this.players[j], dt);
  }
  /** Moves a pair apart, or only the first of them. */
  part(a: Player, b: Player, dt = DT, both = true) {
    const gap = MOVE.halfWidth * 2;
    if (!a.alive || !b.alive || a.mantle || b.mantle) return;
    if (a.pos.y > b.pos.y + b.height || b.pos.y > a.pos.y + a.height) return;
    let x = b.pos.x - a.pos.x,
      z = b.pos.z - a.pos.z,
      d = Math.hypot(x, z);
    if (d >= gap) return;
    if (d < 0.001) [x, z, d] = [1, 0, 1];
    const push = Math.min(gap - d, 5 * dt) / 2 / d;
    for (const [p, s] of both
      ? ([
          [a, -1],
          [b, 1],
        ] as const)
      : ([[a, -1]] as const)) {
      const vel = copy(p.vel);
      this.moveAxis(p, 'x', x * push * s, 0);
      this.moveAxis(p, 'z', z * push * s, 0);
      p.vel = vel;
    }
  }

  private stepPractice(dt: number) {
    const [me, target] = this.players;
    if (this.mends) me.hp = Math.min(100, me.hp + 20 * dt);
    // Lead never runs out here, so what is dumped mustn't pile up for ever.
    this.pickups = this.pickups.filter(q => q.not === undefined || this.time - q.born < FFA.leftovers);
    if (!target.alive && (this.respawnT -= dt) <= 0) {
      this.players[1] = { ...this.spawn(1, 0), pos: v3((this.rand() - 0.5) * 8, 0, 9.5) };
      this.players[1].prev = copy(this.players[1].pos);
    }
  }

  // ---------------------------------------------------------------- alloys

  tier(p: Player | number, a: Alloy) {
    return this.alloys ? tierOf(this.builds[typeof p === 'number' ? p : p.id], a) : 0;
  }
  private earn(id: number, n: number) {
    if (!this.alloys || this.practice) return;
    this.ore[id] = Math.min(ORE.most, this.ore[id] + taper(n, this.ore[id] + spentOn(this.builds[id])));
  }
  /** Whether an alloy is theirs at once. In a fight it takes both hands and a moment. */
  instant(p: Player) {
    return this.practice || !p.alive || this.phase !== 'live';
  }
  /** What the next tier would take. On the range everything is free, and a full one can be emptied again. */
  offer(id: number, a: Alloy) {
    const o = offer(this.builds[id], this.ore[id], a);
    return this.practice ? { ...o, cost: 0, no: null } : o;
  }
  private choose(p: Player, n: number) {
    const a = ALLOYS[n - 1];
    if (!this.trades || !a || p.forge) return;
    if (p.smelt) {
      const same = p.smelt === n;
      p.smelt = p.smeltT = 0;
      if (same) return;
    }
    const { no } = this.offer(p.id, a);
    if (no) this.events.push({ t: 'refused', p: p.id, alloy: a, no });
    else if (this.instant(p)) this.take(p, a);
    else {
      p.smelt = n;
      p.smeltT = 0;
      this.events.push({ t: 'smelt', p: p.id });
    }
  }
  /** Pays for the next tier and has it. Online only the server says so. */
  private take(p: Player, a: Alloy) {
    if (this.online?.decides === false) return;
    const { tier, cost, no } = this.offer(p.id, a);
    if (no) return;
    let b = this.builds[p.id];
    if (this.practice && tier >= 3)
      for (const q of ALLOYS) if (tierOf(b, q) === 3 && q !== a) b = withTier(b, q, 2);
    const now = tier > 3 ? 0 : tier;
    this.builds[p.id] = withTier(b, a, now);
    if (!this.practice) this.ore[p.id] -= cost;
    p.helm = this.tier(p, 'plate') >= 3;
    p.shield = Math.min(p.shield, this.shieldOf(p));
    if (now) this.events.push({ t: 'alloy', p: p.id, alloy: a, tier: now });
  }
  /** The most shield they can put on. */
  shieldOf(p: Player) {
    return ALLOY.plate.shield[this.tier(p, 'plate')];
  }
  /** Lead for one pull of the trigger. */
  shotCost(p: Player, w: WeaponId = p.weapon) {
    return p.stoke > 0 ? 0 : WEAPONS[w].perShot;
  }
  intervalOf(p: Player) {
    return WEAPONS[p.weapon].interval / (this.tier(p, 'furnace') >= 2 ? ALLOY.furnace.rate : 1);
  }
  wallCost(p: Player) {
    return this.tier(p, 'mason') ? ALLOY.mason.cost : LEAD.wallCost;
  }
  /** Whether nobody hears them walk. Running, everyone does. */
  quiet(p: Player) {
    return !p.sprinting && this.tier(p, 'glass') > 0;
  }
  /** How much further than usual their steps carry. */
  noise(p: Player) {
    return this.tier(p, 'quicksilver') ? ALLOY.quicksilver.loud : 1;
  }
  /** See-through while slow or still, and plain to see for a while after a shot, a blow or a wound. */
  private stepVeil(p: Player, dt: number) {
    const g = ALLOY.glass,
      n = this.tier(p, 'glass'),
      pace = Math.hypot(p.vel.x, p.vel.z);
    p.exposed = Math.max(0, p.exposed - dt);
    const to =
      n < 2 || p.exposed > 0 || p.mantle || p.sliding || this.carried(p.id) >= 0
        ? 0
        : n > 2 && pace < g.still && p.grounded
          ? g.gone
          : pace < g.slow
            ? g.faint
            : 0;
    p.veil = p.veil < to ? Math.min(to, p.veil + dt / g.fade) : Math.max(to, p.veil - (dt / g.fade) * 4);
  }

  // ---------------------------------------------------------------- player

  private stepPlayer(p: Player, inp: Input, dt: number, frozen: boolean) {
    p.clock += dt;
    p.yaw = inp.yaw;
    p.pitch = inp.pitch;
    p.aim = copy(inp.aim);
    p.cooldown = Math.max(0, p.cooldown - dt);
    p.swing = Math.max(0, p.swing - dt);
    p.swung = Math.max(0, p.swung - dt);
    p.bloom = Math.max(0, p.bloom - dt * 0.09);
    p.sinceShot += dt;
    if (p.sinceShot > HEAT.rest)
      p.heat = Math.max(0, p.heat - HEAT.cool * (this.tier(p, 'furnace') ? ALLOY.furnace.cool : 1) * dt);
    p.slideCd = Math.max(0, p.slideCd - dt);
    p.dumpCd = Math.max(0, p.dumpCd - dt);
    p.safe = Math.max(0, p.safe - dt);
    p.rush = Math.max(0, p.rush - dt);
    p.stoke = Math.max(0, p.stoke - dt);
    if (p.infiniteLead) p.lead = 999;

    this.stepActions(p, inp, dt, frozen);
    this.stepEmote(p, inp);
    if (p.mantle) this.stepMantle(p, inp, dt);
    else this.stepMove(p, inp, dt, frozen);
    if (this.alloys) this.stepVeil(p, dt);
    if (this.arena.melt !== undefined && p.pos.y < this.arena.melt && this.online?.decides !== false)
      this.fallIn(p);
  }

  /** Choosing the one you are doing stops it, and so does doing anything else. */
  private stepEmote(p: Player, i: Input) {
    const busy =
      i.mx ||
      i.mz ||
      i.jump ||
      i.crouch ||
      i.fire ||
      i.melee ||
      i.ads ||
      i.heal ||
      i.dig ||
      i.wall ||
      i.melt ||
      i.dump ||
      i.select;
    if (busy || p.forge || p.smelt || p.mantle || p.sliding || !p.grounded) p.emote = 0;
    else if (i.emote) p.emote = i.emote === p.emote ? 0 : i.emote;
  }

  weight(p: Player) {
    if (p.infiniteLead) return 1;
    const load = p.lead + p.shield * ALLOY.plate.weight;
    return 1 - LEAD.heavySlow * clamp((load - LEAD.heavyFrom) / (LEAD.heavyFull - LEAD.heavyFrom), 0, 1);
  }

  /** Times as fast as anyone else on foot. */
  pace(p: Player) {
    const q = ALLOY.quicksilver;
    return this.weight(p) * (this.tier(p, 'quicksilver') ? q.speed : 1) * (p.rush > 0 ? q.rush : 1);
  }

  private stepActions(p: Player, inp: Input, dt: number, frozen: boolean) {
    if (inp.select) {
      p.smelt = p.smeltT = 0;
      this.select(p, inp.select);
    }
    if (inp.alloy) this.choose(p, inp.alloy);
    if (p.smelt) {
      p.smeltT += dt;
      if (p.smeltT >= ALLOY.time - SOON) {
        const a = ALLOYS[p.smelt - 1];
        p.smelt = p.smeltT = 0;
        p.cooldown = Math.max(p.cooldown, 0.12);
        this.take(p, a);
      }
    }
    if (p.forge) {
      p.forge.t += dt;
      if (p.forge.t >= LEAD.forgeTime - SOON) {
        const w = p.forge.weapon;
        p.owned.add(w);
        p.weapon = w;
        p.forge = null;
        p.cooldown = 0.12;
        this.stats[p.id].leadGuns += WEAPONS[w].forge;
        this.events.push({ t: 'forged', p: p.id, weapon: w });
      }
    }
    const tied = !!p.forge || !!p.smelt;
    if (inp.melt && p.weapon !== 'pistol' && !tied) {
      p.lead += WEAPONS[p.weapon].forge * LEAD.meltReturn;
      p.owned.delete(p.weapon);
      p.weapon = [...WEAPON_ORDER].reverse().find(w => p.owned.has(w))!;
      this.events.push({ t: 'melt', p: p.id });
    }
    if (inp.dump && p.dumpCd <= SOON && !frozen) this.dump(p, inp.dump);

    // Both hands are taken while forging or climbing. Otherwise a blow comes before anything else you hold down.
    const strikes = inp.melee && !frozen && !tied && !p.mantle;
    if (strikes && p.swing <= SOON) this.strike(p);
    const busy = p.swung > SOON;

    const shield = this.shieldOf(p),
      room = p.hp < 100 || p.shield < shield,
      canHeal = inp.heal && !busy && !tied && p.grounded && room && p.lead >= 1 && !frozen && !p.sliding;
    p.healing = canHeal ? p.healing + dt : 0;
    if (p.healing > LEAD.healWindup) {
      // Once nothing hurts, it goes on over you instead.
      const whole = p.hp >= 100,
        n = Math.min(LEAD.healPerSecond * dt, whole ? shield - p.shield : 100 - p.hp, p.lead);
      if (whole) p.shield += n;
      else {
        p.hp += n;
        this.stats[p.id].healed += n;
      }
      p.lead -= n;
    }

    p.digging = inp.dig && !busy && !p.healing && !tied && !frozen && !p.mantle && this.dig(p, dt);
    p.ads = inp.ads && !busy && !tied && !p.healing && !p.digging && !p.mantle;
    if (inp.wall && !frozen && !p.smelt) this.placeWall(p, inp);

    const w = WEAPONS[p.weapon];
    const pressed = inp.fire && (w.auto || !p.triggerHeld);
    // Tapping slightly early still counts, so fast semi-auto clicks are never eaten.
    if (!inp.fire) p.triggerHeld = false;
    const free = !strikes && !busy && !tied && !p.healing && !p.digging && !p.mantle;
    if (pressed && free && p.cooldown <= SOON && !frozen) {
      p.triggerHeld = true;
      const need = this.shotCost(p);
      if (p.lead < need) {
        p.cooldown = 0.25;
        this.events.push({ t: 'dry', p: p.id, need });
      } else this.fire(p);
    }
  }

  private select(p: Player, w: WeaponId) {
    if (p.forge) {
      p.lead += WEAPONS[p.forge.weapon].forge;
      const same = p.forge.weapon === w;
      p.forge = null;
      this.events.push({ t: 'forgeCancel', p: p.id });
      if (same) return;
    }
    if (p.owned.has(w)) {
      if (p.weapon === w) return;
      // Each gun keeps its own cooldown: swapping to a sidearm is quick, swapping back can't skip a bolt pull.
      p.readyAt[p.weapon] = p.clock + p.cooldown;
      p.weapon = w;
      p.cooldown = Math.max(0.22, (p.readyAt[w] ?? 0) - p.clock);
      this.events.push({ t: 'equip', p: p.id });
    } else if (p.lead >= WEAPONS[w].forge) {
      p.lead -= WEAPONS[w].forge;
      p.forge = { weapon: w, t: 0 };
      this.events.push({ t: 'forgeStart', p: p.id });
    } else this.events.push({ t: 'denied', p: p.id, what: w, need: WEAPONS[w].forge });
  }

  spreadOf(p: Player) {
    const w = WEAPONS[p.weapon];
    const move = Math.min(1, Math.hypot(p.vel.x, p.vel.z) / MOVE.sprint) * 0.014 + (p.grounded ? 0 : 0.014);
    const hot = w.heat ? (Math.max(0, p.heat - HEAT.free) / (1 - HEAT.free)) * HEAT.spread : 0;
    // Steadies as you sink, so tapping crouch isn't enough.
    const low = p.crouching ? clamp((MOVE.stand - p.height) / (MOVE.stand - MOVE.crouch), 0, 1) : 0;
    const cone = (p.ads ? w.adsSpread + move * 0.4 : w.spread + move) + (p.bloom + hot) * (p.ads ? 0.6 : 1);
    return cone * (1 - (1 - CROUCH_SPREAD) * low);
  }

  /** Where bullets leave from. Deliberately the shoulder, not the animated muzzle. */
  shotOrigin(p: Player): V3 {
    const e = eyeOf(p);
    return v3(e.x + Math.cos(p.yaw) * 0.16, e.y - 0.12, e.z - Math.sin(p.yaw) * 0.16);
  }

  aimDir(p: Player): V3 {
    const look = dirFrom(p.yaw, p.pitch);
    const d = norm(sub(p.aim, this.shotOrigin(p)));
    return dot(d, look) > 0.6 ? d : look;
  }

  private fire(p: Player) {
    const w = WEAPONS[p.weapon];
    // Shots after a round is won can't hurt anyone, so they don't count against your aim.
    const s = this.stats[p.id],
      g = this.phase === 'live' ? s.guns[w.id] : null;
    if (g) g.shots++;
    const cost = this.shotCost(p),
      interval = this.intervalOf(p);
    if (!p.infiniteLead) {
      p.lead -= cost;
      if (g) s.leadShot += cost;
    }
    p.safe = 0;
    p.exposed = ALLOY.glass.shown;
    p.cooldown = interval;
    p.swing = Math.max(p.swing, interval * MELEE.afterShot);
    p.sinceShot = 0;
    const o = this.shotOrigin(p),
      base = this.aimDir(p),
      cone = this.spreadOf(p);
    p.bloom = Math.min(w.bloomMax, p.bloom + w.bloom);
    p.heat = Math.min(1, p.heat + w.heat);
    const side = norm(v3(-base.z, 0, base.x));
    const up = v3(
      side.y * base.z - side.z * base.y,
      side.z * base.x - side.x * base.z,
      side.x * base.y - side.y * base.x,
    );
    const ends: V3[] = [];
    const hits = new Map<Player, { dmg: number; plain: number; head: boolean; pos: V3 }>(),
      foes = this.enemies(p).filter(q => q.alive),
      targets = foes.map(q => (this.online ? this.online.seen(q) : q)),
      all = this.online?.cover() ?? this.boxes,
      // A master mason shoots through what they built.
      own = this.tier(p, 'mason') >= 3 ? this.walls.filter(q => q.owner === p.id).map(q => q.box) : [],
      cover = own.length
        ? all.filter(b => b.wallId === undefined || !own.some(q => q.wallId === b.wallId))
        : all,
      rand = this.online?.luck() ?? this.rand;
    for (let i = 0; i < w.pellets; i++) {
      const a = rand() * Math.PI * 2,
        r = Math.sqrt(rand()) * cone;
      const d = norm(add(add(base, side, Math.cos(a) * r), up, Math.sin(a) * r));
      const wall = raycast(cover, o, d, 120);
      let body = null as { t: number; head: boolean } | null,
        foe = null as Player | null;
      targets.forEach((q, n) => {
        const hit = q && rayPlayer(o, d, q);
        if (hit && (!body || hit.t < body.t)) {
          body = hit;
          foe = foes[n];
        }
      });
      if (body && foe && (!wall || body.t < wall.t)) {
        const k = clamp((body.t - w.falloffStart) / (w.falloffEnd - w.falloffStart), 0, 1);
        const h = hits.get(foe) ?? { dmg: 0, plain: 0, head: false, pos: o },
          past = own.length && raycast(own, o, d, body.t) ? ALLOY.mason.through : 1,
          dmg = w.damage * (1 - 0.65 * k) * past;
        h.plain += dmg;
        h.dmg += dmg * (body.head ? HEADSHOT : 1);
        h.head ||= body.head;
        h.pos = add(o, d, body.t);
        hits.set(foe, h);
        ends.push(h.pos);
      } else if (wall) {
        const pos = add(o, d, wall.t);
        ends.push(pos);
        this.impact(pos, wall.normal, wall.box, (cost * LEAD.missReturn) / w.pellets, w.damage, p.id);
      } else ends.push(add(o, d, 60));
    }
    this.events.push({ t: 'shot', p: p.id, weapon: w.id, ends });
    if (w.selfPush) {
      const k = p.grounded ? 0.45 : 1;
      p.vel = add(p.vel, base, -w.selfPush * k);
      if (!p.grounded) p.vel.y = Math.max(p.vel.y, -base.y * w.selfPush);
    }
    let landed = false,
      head = false;
    for (const [foe, h] of hits) {
      const dealt = this.damage(foe, p.id, h.dmg, h.head, h.pos, base, w.push * w.pellets, w.id, h.plain);
      if (!g || !dealt) continue;
      landed = true;
      head ||= h.head;
      g.damage += dealt;
      s.damage += dealt;
      s.longest = Math.max(s.longest, dist(o, h.pos));
      if (!foe.alive) {
        g.kills++;
        s.kills++;
        s.streak = Math.max(s.streak, this.streak[p.id]);
      }
    }
    if (g && landed) g.hits++;
    if (head) s.headshots++;
  }

  /** Hits the nearest enemy within arm's reach and in front, or else whatever is there. */
  private strike(p: Player) {
    p.swing = MELEE.interval;
    p.swung = MELEE.recover;
    p.safe = 0;
    p.exposed = ALLOY.glass.shown;
    const s = this.stats[p.id],
      g = this.phase === 'live' ? s.melee : null;
    if (g) g.shots++;
    const from = chestOf(p),
      ahead = dirFrom(p.yaw, 0),
      cover = this.online?.cover() ?? this.boxes,
      clear = (a: V3, b: V3) => !raycast(cover, a, norm(sub(b, a)), dist(a, b));
    let foe = null as Player | null,
      at = from,
      near = MELEE.reach;
    for (const f of this.enemies(p)) {
      const q = f.alive ? (this.online ? this.online.seen(f) : f) : null;
      if (!q) continue;
      const spot = v3(q.pos.x, clamp(from.y, q.pos.y + 0.25, q.pos.y + q.height - 0.2), q.pos.z),
        d = dist(from, spot),
        x = spot.x - from.x,
        z = spot.z - from.z,
        flat = Math.hypot(x, z);
      // Chest to chest there is no missing them.
      const faced = flat < 0.5 || (x * ahead.x + z * ahead.z) / flat > MELEE.facing;
      if (d >= near || !faced || !(clear(from, spot) || clear(eyeOf(p), headOf(q)))) continue;
      foe = f;
      at = spot;
      near = d;
    }
    if (!foe) {
      const o = this.shotOrigin(p),
        look = dirFrom(p.yaw, p.pitch),
        wall = raycast(cover, o, look, MELEE.reach - 0.3),
        end = wall && add(o, look, wall.t);
      if (wall) this.impact(end!, wall.normal, wall.box, 0, MELEE.damage, p.id);
      this.events.push({ t: 'swing', p: p.id, hit: false, end });
      return;
    }
    this.events.push({ t: 'swing', p: p.id, hit: true, end: null });
    // Step into it, so the blow looks as near as it was and the next one is in reach too.
    const lx = at.x - from.x,
      lz = at.z - from.z,
      gap = Math.hypot(lx, lz);
    if (p.grounded && !p.sliding && gap > MELEE.lunge) {
      const more = MOVE.sprint * this.pace(p) - (p.vel.x * lx + p.vel.z * lz) / gap;
      if (more > 0) {
        p.vel.x += (lx / gap) * more;
        p.vel.z += (lz / gap) * more;
      }
    }
    const dir = near > 0.01 ? norm(sub(at, from)) : ahead,
      dealt = this.damage(foe, p.id, MELEE.damage, false, add(at, dir, -0.2), dir, MELEE.push, 'melee');
    if (!g || !dealt) return;
    g.hits++;
    g.damage += dealt;
    s.damage += dealt;
    if (foe.alive) return;
    g.kills++;
    s.kills++;
    s.streak = Math.max(s.streak, this.streak[p.id]);
  }

  /** Someone new has taken this body: what the last one was on the way to isn't theirs. */
  afresh(id: number) {
    this.streak[id] = 0;
    this.burst[id] = { n: 0, at: -99 };
    this.nemesis = this.nemesis.map((q, i) => (q === id || i === id ? -1 : q));
    // What was earned in this seat is there to be spent again, so nobody joins far behind.
    if (!this.alloys || this.practice) return;
    this.ore[id] = Math.min(ORE.most, this.ore[id] + spentOn(this.builds[id]));
    this.builds[id] = 0;
    Object.assign(this.players[id], { shield: 0, helm: false, smelt: 0, smeltT: 0, rush: 0, stoke: 0 });
  }
  /** Counts the kill towards runs and bursts, and sees what it earns. */
  private finish(v: Player, by: number, weapon: Cause, head: boolean, pos: V3): Finish {
    const k = this.players[by],
      ended = this.streak[v.id],
      b = this.burst[by];
    this.streak[v.id] = 0;
    this.burst[v.id].n = 0;
    if (by === v.id) return { weapon: k.weapon, head, run: 0, badges: [] };
    const run = ++this.streak[by];
    if (this.practice) return { weapon, head, run, badges: [] };
    b.n = this.time - b.at <= BURST ? b.n + 1 : 1;
    b.at = this.time;
    const badges = badgesFor({
      weapon,
      head,
      far: dist(k.pos, pos),
      burst: b.n,
      run,
      ended,
      first: !this.drawn,
      payback: this.nemesis[by] === v.id,
      health: k.alive ? k.hp : 100,
      sliding: k.sliding,
      grounded: k.grounded || !!k.mantle,
    });
    this.drawn = true;
    this.nemesis[v.id] = by;
    if (this.nemesis[by] === v.id) this.nemesis[by] = -1;
    const got = this.stats[by].badges;
    for (const q of badges) got[q] = (got[q] ?? 0) + 1;
    const over = tiersIn(this.builds[v.id]) - tiersIn(this.builds[by]);
    this.earn(by, this.killPay * (ORE.kill + ORE.badge * badges.length) + ORE.bounty * Math.max(0, over));
    return { weapon, head, run, badges };
  }

  private impact(pos: V3, normal: V3, box: Box, value: number, dmg: number, by: number) {
    this.events.push({ t: 'impact', pos, normal, lead: value > 0, metal: box.kind === 'wall' });
    if (this.online?.decides === false) return;
    if (box.kind === 'melt') return;
    const tile = tileOf(box.wallId);
    if (tile >= 0 && this.tiles) {
      const left = this.tiles[tile] - dmg;
      // The rest of a blast that has just broken it goes nowhere: one shot never opens two layers.
      if (!this.tiles[tile]) return;
      if (left <= 0) return this.breakTile(tile, by, value);
      this.hurtTile(tile, left);
    } else if (box.wallId !== undefined) {
      const wall = this.walls.find(w => w.id === box.wallId);
      if (wall && (wall.hp -= dmg) <= 0) {
        this.removeWall(wall, false);
        return;
      }
    }
    if (value <= 0) return;
    this.slugs.push({ id: this.nextId++, pos, normal, value, born: this.time, wallId: box.wallId });
    if (this.slugs.length > LEAD.maxSlugs) this.slugs.shift();
  }

  /** Returns the health and shield it took. */
  private damage(
    v: Player,
    by: number,
    dmg: number,
    head: boolean,
    pos: V3,
    dir: V3,
    push: number,
    weapon: Cause = this.players[by].weapon,
    /** What it would be without the head. */
    plain = dmg,
  ) {
    if (this.phase !== 'live' || v.safe > 0) return 0;
    if (head && v.helm) {
      dmg = plain;
      head = false;
      if (this.online?.decides !== false) v.helm = false;
    } else if (head && this.tier(v, 'glass')) dmg *= ALLOY.glass.brittle;
    const bite = weapon === 'melee' ? ALLOY.plate.melee : 1,
      stopped = Math.min(v.shield, dmg * bite),
      clang = stopped > 0;
    this.events.push({ t: 'hit', from: by, to: v.id, dmg, head, pos, dir, clang });
    if (this.online?.decides === false) return 0;
    v.exposed = ALLOY.glass.shown;
    v.shield -= stopped;
    dmg -= stopped / bite;
    const took = Math.min(dmg, v.hp);
    this.struck[v.id] = { by, at: this.time, dir };
    v.hp -= dmg;
    v.emote = 0;
    v.vel.x += dir.x * push * 0.5;
    v.vel.z += dir.z * push * 0.5;
    this.feed(this.players[by], took);
    const dealt = took + stopped / bite;
    // The same number for both sides, whether a shield or the body took it.
    this.stats[v.id].taken += dealt;
    if (v.hp > 0) return dealt;
    this.goDown(v, by, weapon, head, pos, dir, 3 + push);
    return dealt;
  }

  /** What a wound is worth to whoever gave it. Shields give nothing. */
  private feed(k: Player, took: number) {
    this.earn(k.id, took * ORE.damage * this.killPay);
    const n = this.tier(k, 'lodestone');
    if (!k.alive || n < 2) return;
    if (!k.infiniteLead) k.lead += took * ALLOY.lodestone.lead;
    if (n < 3) return;
    const back = Math.min(100 - k.hp, took * ALLOY.lodestone.health);
    k.hp += back;
    this.stats[k.id].healed += back;
  }

  private goDown(
    v: Player,
    by: number,
    weapon: Cause,
    head: boolean,
    pos: V3,
    dir: V3,
    force: number,
    fall = false,
  ) {
    v.hp = 0;
    v.alive = false;
    v.smelt = v.smeltT = v.shield = v.veil = 0;
    const k = this.players[by];
    if (by !== v.id && k.alive) {
      if (this.tier(k, 'quicksilver') >= 3) k.rush = ALLOY.quicksilver.rushTime;
      if (this.tier(k, 'furnace') >= 3) {
        k.heat = 0;
        k.stoke = ALLOY.furnace.freeTime;
      }
    }
    this.stats[v.id].deaths++;
    this.events.push({
      t: 'death',
      p: v.id,
      by,
      pos,
      dir,
      force,
      ...this.finish(v, by, weapon, head, pos),
      fall,
    });
    if (fall) v.lead = 0;
    else this.dropLead(v);
    if (this.practice) {
      this.respawnT = 1.6;
      return;
    }
    if (by !== v.id) this.kills[by]++;
    this.deaths[v.id]++;
    if (this.comesBack) {
      if (this.rules === 'ffa' || this.rules === 'kills') this.points[this.teamOf(by)]++;
      this.dropFlag(v);
      this.back[v.id] = --this.livesLeft[v.id] >= 0 ? this.respawn : Infinity;
      this.fallen.push({ pos: copy(v.pos), at: this.time });
      return;
    }
    const left = new Set(this.players.filter(q => q.alive).map(q => q.team));
    if (left.size > 1) return;
    const winner = [...left][0];
    this.wins[winner]++;
    this.lastWinner = winner;
    this.setPhase('over', ROUND.over, winner);
  }

  // ---------------------------------------------------------------- floor that breaks

  /** Brings `boxes` up to date with the walls and tiles there are. */
  rebuild() {
    this.boxes = liveBoxes(
      this.ground,
      this.walls.map(w => w.box),
    );
  }
  /** The whole floor again. */
  mendFloor() {
    this.broke = [];
    this.digs = [];
    this.crumbling = false;
    this.liveFor = 0;
    this.doomed = [];
    this.edge = [];
    if (this.arena.tiles) this.setTiles(new Uint8Array(this.arena.tiles.length).fill(TILE.hp));
  }
  setTiles(hp: Uint8Array) {
    const gone = new Set(this.arena.tiles!.filter((_, i) => !hp[i]));
    this.tiles = hp;
    this.ground = gone.size
      ? { half: this.arena.half, boxes: this.arena.boxes.filter(b => !gone.has(b)) }
      : this.arena;
    this.rebuild();
  }
  /** Puts back what has been gone long enough, unless somebody is standing there. */
  private patch() {
    const back = this.arena.tiles!.flatMap((b, i) =>
      !this.tiles![i] &&
      this.time - (this.broke[i]?.at ?? 0) > PATCH.mend &&
      !this.players.some(
        p => p.alive && overlaps(b, p.pos.x, p.pos.y, p.pos.z, MOVE.halfWidth + 0.05, p.height),
      )
        ? [i]
        : [],
    );
    for (const i of back) this.closeTile(i);
  }
  /** One that was gone is there again. */
  closeTile(i: number, hp: number = TILE.hp) {
    const all = this.tiles!.slice();
    all[i] = hp;
    this.setTiles(all);
  }
  /** Changes how much a tile can still take. */
  hurtTile(i: number, left: number) {
    this.tiles = this.tiles!.slice();
    this.tiles[i] = left;
  }
  /** Takes a tile away, and lets go of what lay on it. Returns the lead that was stuck in it. */
  openTile(i: number) {
    const b = this.arena.tiles![i];
    if (this.tiles![i]) this.ground = without(this.ground, b);
    this.hurtTile(i, 0);
    this.rebuild();
    let stuck = 0;
    this.slugs = this.slugs.filter(s => s.wallId !== b.wallId || ((stuck += s.value), false));
    for (const q of this.pickups)
      if (q.rest && Math.abs(q.pos.y - b.max.y) < 0.3 && over(b, q.pos, 0.1)) q.rest = false;
    this.events.push({
      t: 'tile',
      id: i,
      pos: v3((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2),
    });
    return stuck;
  }
  /** Breaks a tile. Its lead, and whatever was shot into it, flies out. `by` is -1 when it fell by itself. */
  private breakTile(i: number, by: number, more = 0) {
    const tiles = this.arena.tiles!,
      b = tiles[i];
    if (!this.tiles![i]) return;
    this.broke[i] = { by, at: this.time };
    // Digging is loud: anyone near can tell roughly where it is.
    if (by >= 0) {
      this.digs = this.digs.filter(d => this.time - d.at < 3);
      this.digs.push({
        by,
        at: this.time,
        pos: v3((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2),
      });
    }
    const value = this.openTile(i) + more + LEAD.tile;
    for (const w of this.walls.filter(w => Math.abs(w.box.min.y - b.max.y) < 0.05 && over(b, w.box.turn!)))
      this.removeWall(w, false);
    tiles.forEach((q, k) => q.on === i && this.breakTile(k, by));
    if (by < 0) return;
    const x = (b.min.x + b.max.x) / 2,
      z = (b.min.z + b.max.z) / 2,
      // Out of the top if that is clear, so most of it lands beside the hole. In a tunnel it spills where it was.
      up = isFree(this.boxes, x, b.max.y + 0.1, z, 0.2, 0.6);
    const parts = up ? 2 : 1;
    for (let k = 0; k < parts; k++) {
      const a = this.rand() * Math.PI * 2,
        s = (up ? 2 : 0.6) + this.rand();
      this.pickups.push({
        id: this.nextId++,
        pos: v3(x, up ? b.max.y + 0.1 : (b.min.y + b.max.y) / 2, z),
        vel: v3(Math.cos(a) * s, up ? 5 + this.rand() * 1.5 : 1, Math.sin(a) * s),
        value: value / parts,
        rest: false,
        born: this.time,
        pile: -1,
      });
    }
  }
  /** Two people who can't reach each other could wait all day. In the end the floor decides. */
  private stepFloor(dt: number) {
    const tiles = this.arena.tiles;
    if (!tiles || !isDeep(this.arena)) return;
    this.liveFor += dt;
    if (this.liveFor < CRUMBLE.after) return;
    if (!this.crumbling) {
      this.crumbling = true;
      const columns = new Map<string, number[]>();
      tiles.forEach((b, i) => {
        const k = `${b.min.x},${b.min.z}`;
        if (b.on === undefined) columns.set(k, [...(columns.get(k) ?? []), i]);
      });
      this.edge = [...columns.values()]
        .map(list => {
          const b = tiles[list[0]],
            out = Math.max(Math.abs(b.min.x + b.max.x), Math.abs(b.min.z + b.max.z)) / 2;
          return { list, out: out + this.rand() * TILE.size };
        })
        .sort((a, b) => a.out - b.out)
        .map(c => c.list);
      this.span = this.edge.length;
      this.events.push({ t: 'crumble' });
    }
    const due = Math.ceil(this.span * (1 - (this.liveFor - CRUMBLE.after) / CRUMBLE.over));
    while (this.edge.length && this.edge.length > due)
      for (const i of this.edge.pop()!)
        if (this.tiles![i]) {
          this.hurtTile(i, 1);
          this.doomed.push({ i, at: this.time + CRUMBLE.warn });
        }
    while (this.doomed.length && this.doomed[0].at <= this.time) this.breakTile(this.doomed.shift()!.i, -1);
  }
  /** Into the molten lead. It counts for whoever opened the floor there, or had just hit them. */
  private fallIn(p: Player) {
    const dir = v3(0, -1, 0),
      pos = copy(p.pos);
    // Once the round is decided it costs nothing.
    if (this.phase !== 'live') {
      p.alive = false;
      this.events.push({
        t: 'death',
        p: p.id,
        by: p.id,
        pos,
        dir,
        force: 1,
        weapon: p.weapon,
        head: false,
        run: 0,
        badges: [],
        fall: true,
      });
      return;
    }
    let last = { by: -1, at: -Infinity };
    this.arena.tiles?.forEach((b, i) => {
      const q = this.broke[i];
      if (q && q.at > last.at && over(b, p.pos)) last = q;
    });
    const hit = this.struck[p.id],
      foe = (by: number) => by >= 0 && this.teamOf(by) !== p.team,
      by =
        foe(last.by) && this.time - last.at < 8
          ? last.by
          : hit && foe(hit.by) && this.time - hit.at < 4
            ? hit.by
            : p.id;
    if (by !== p.id) {
      const s = this.stats[by];
      s.kills++;
      s.streak = Math.max(s.streak, this.streak[by] + 1);
    }
    this.goDown(p, by, this.players[by].weapon, false, pos, dir, 1, true);
  }

  private dropLead(p: Player) {
    const total =
      p.lead + (p.forge ? WEAPONS[p.forge.weapon].forge : 0) + WEAPONS[p.weapon].forge * LEAD.meltReturn;
    p.lead = 0;
    this.scatter(p, this.practice ? 0 : total, 1.5, 2.5);
  }
  /** Throws away a share of what you carry. Some is lost for good; the rest lies at your feet for whoever wants it. */
  private dump(p: Player, percent: number) {
    if (p.lead < 1) return;
    const total = Math.max(1, Math.floor((p.lead * clamp(percent, 0, 100)) / 100));
    p.dumpCd = LEAD.dumpRest;
    p.lead -= total;
    this.stats[p.id].dumped += total;
    this.events.push({ t: 'dump', p: p.id });
    if (this.online?.decides === false) return;
    const lost = LEAD.dumpLoss + this.rand() * (LEAD.dumpLossMost - LEAD.dumpLoss);
    this.scatter(p, total * (1 - lost), 0.6, 1, p.life);
  }
  /** Loose lead bursts out of somebody, at `slow` metres a second and up to `more` on top. */
  private scatter(p: Player, total: number, slow: number, more: number, not?: number) {
    const n = clamp(Math.ceil(total / 10), 0, 16);
    for (let i = 0; i < n; i++) {
      const a = this.rand() * Math.PI * 2,
        s = slow + this.rand() * more;
      this.pickups.push({
        id: this.nextId++,
        pos: v3(p.pos.x, p.pos.y + 1, p.pos.z),
        vel: v3(Math.cos(a) * s, 3 + this.rand() * 3, Math.sin(a) * s),
        value: total / n,
        rest: false,
        born: this.time,
        pile: -1,
        not,
      });
    }
  }

  // ---------------------------------------------------------------- lead in the world

  /** Returns true while there is something in reach to dig. */
  private dig(p: Player, dt: number): boolean {
    p.digT -= dt;
    const c = chestOf(p);
    let best: Slug | null = null,
      bd = LEAD.digReach;
    for (const s of this.slugs) {
      const d = dist(s.pos, c);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    if (this.online?.decides === false) return !!best || !!this.nearWall(p);
    const fast = this.tier(p, 'mason') ? ALLOY.mason.dig : 1;
    if (best) {
      if (p.digT <= 0) {
        p.digT = LEAD.digInterval / fast;
        p.lead += best.value;
        this.stats[p.id].dug += best.value;
        this.slugs.splice(this.slugs.indexOf(best), 1);
        this.events.push({ t: 'dig', p: p.id, pos: best.pos });
      }
      return true;
    }
    const wall = this.nearWall(p);
    if (!wall) return false;
    const frac = (dt * fast) / LEAD.wallMineTime;
    const take = Math.min(frac, 1 - wall.mined);
    wall.mined += take;
    // What is gone no longer stops anything, and lead stuck in it sinks with it.
    this.sink(wall);
    // A mason's wall costs less, so it gives them less, but it is worth more to the other side.
    const worth = !this.tier(wall.owner, 'mason')
      ? LEAD.wallRefund
      : this.teamOf(wall.owner) === p.team
        ? ALLOY.mason.own
        : ALLOY.mason.theirs;
    const back = take * worth * clamp(wall.hp / wall.full, 0, 1);
    p.lead += back;
    this.stats[p.id].dug += back;
    if (p.digT <= 0) {
      p.digT = LEAD.digInterval * 1.5;
      const b = wall.box,
        at = (this.rand() - 0.5) * 2.2,
        along = (mid: number, way: number) => mid + way * at;
      this.events.push({
        t: 'dig',
        p: p.id,
        pos: v3(
          along(b.turn!.x, b.turn!.c),
          b.min.y + this.rand() * (b.max.y - b.min.y),
          along(b.turn!.z, -b.turn!.s),
        ),
      });
    }
    if (wall.mined >= 1) this.removeWall(wall, true);
    return true;
  }

  /** Lowers a wall to match how much of it has been taken. */
  sink(wall: Wall) {
    const top = wall.box.min.y + LEAD.wallHeight * (1 - (1 - LEAD.wallLeft) * wall.mined);
    wall.box.max.y = top;
    for (const s of this.slugs) if (s.wallId === wall.id) s.pos.y = Math.min(s.pos.y, top - 0.04);
  }

  nearWall(p: Player): Wall | null {
    for (const w of this.walls) {
      const t = w.box.turn!,
        at = inTurn(t, p.pos.x, p.pos.z);
      if (
        Math.hypot(Math.max(0, Math.abs(at.u) - t.hx), Math.max(0, Math.abs(at.w) - t.hz)) < 1.6 &&
        Math.abs(w.box.min.y - p.pos.y) < 2
      )
        return w;
    }
    return null;
  }

  canDig(p: Player) {
    const c = chestOf(p);
    return this.slugs.some(s => dist(s.pos, c) < LEAD.digReach) || !!this.nearWall(p);
  }

  /**
   * Where a wall would go. A quick one stands square to where you look, just ahead. An aimed one stands where you
   * point, within reach, turned by eighths.
   */
  planWall(
    p: Player,
    o: Pick<Input, 'aim' | 'wallAimed' | 'wallTurn'>,
  ): { box: Box; yaw: number; ok: boolean } {
    let f = dirFrom(p.yaw, 0),
      want: number = LEAD.wallNear;
    if (o.wallAimed) {
      const dx = o.aim.x - p.pos.x,
        dz = o.aim.z - p.pos.z,
        l = Math.hypot(dx, dz);
      if (l > 0.3) f = v3(dx / l, 0, dz / l);
      want = clamp(l, 1.1, LEAD.wallFar);
    }
    const yaw = p.yaw + (o.wallAimed ? (o.wallTurn * Math.PI) / 4 : 0),
      from = v3(p.pos.x, p.pos.y + 1.2, p.pos.z),
      // Never on the far side of something.
      hit = raycast(this.boxes, from, f, want);
    if (hit) want = Math.max(0.8, hit.t - 0.1);
    let first: Box | null = null;
    for (const d of [want, Math.min(want, 1.1)]) {
      const x = from.x + f.x * d,
        z = from.z + f.z * d,
        down = raycast(this.boxes, v3(x, from.y, z), v3(0, -1, 0), 3.5),
        box = turned(x, down ? from.y - down.t : p.pos.y, z, 1.2, LEAD.wallHeight, 0.16, yaw);
      first ??= box;
      const clear = !this.players.some(
        q => q.alive && overlaps(box, q.pos.x, q.pos.y, q.pos.z, MOVE.halfWidth + 0.02, q.height),
      );
      if (down && clear) return { box, yaw, ok: p.lead >= this.wallCost(p) && !p.mantle };
    }
    return { box: first!, yaw, ok: false };
  }

  private placeWall(p: Player, inp: Input) {
    const { box, yaw, ok } = this.planWall(p, inp),
      cost = this.wallCost(p);
    if (!ok) {
      const need = p.lead < cost ? cost : 0;
      this.events.push({ t: 'denied', p: p.id, what: 'wall', need });
      return;
    }
    const mine = this.walls.filter(w => w.owner === p.id);
    if (mine.length >= LEAD.wallMax) this.removeWall(mine[0], false);
    p.lead -= cost;
    this.stats[p.id].leadWalls += cost;
    this.stats[p.id].walls++;
    const id = this.online?.wallId() ?? this.nextId++;
    box.wallId = id;
    const full = this.tier(p, 'mason') >= 2 ? ALLOY.mason.hp : LEAD.wallHp;
    this.walls.push({ id, owner: p.id, box, hp: full, full, yaw, born: this.time, mined: 0 });
    this.boxes.push(box);
    this.events.push({ t: 'wall', p: p.id, id, pos: v3(box.turn!.x, box.min.y, box.turn!.z) });
  }

  private removeWall(w: Wall, mined: boolean) {
    this.walls = this.walls.filter(x => x !== w);
    this.rebuild();
    // Slugs stuck in a wall go down with it.
    this.slugs = this.slugs.filter(s => s.wallId !== w.id);
    const b = w.box;
    this.events.push({
      t: 'wallGone',
      id: w.id,
      yaw: w.yaw,
      mined,
      pos: v3((b.min.x + b.max.x) / 2, b.min.y, (b.min.z + b.max.z) / 2),
    });
  }

  /** Loose lead bounces, then lies still. */
  fall(q: Pick<Pickup, 'pos' | 'vel' | 'rest'>, dt = DT) {
    q.vel.y -= 16 * dt;
    const s = len(q.vel) * dt;
    const hit = s > 0 ? raycast(this.boxes, q.pos, norm(q.vel), s + 0.08) : null;
    if (!hit) {
      q.pos = add(q.pos, q.vel, dt);
      return;
    }
    const vn = dot(q.vel, hit.normal);
    q.vel = add(q.vel, hit.normal, -vn * 1.35);
    q.vel.x *= 0.6;
    q.vel.z *= 0.6;
    if (hit.normal.y > 0.5 && Math.abs(vn) < 1.5) q.rest = true;
  }
  private stepPickups(dt: number) {
    this.arena.scrap.forEach((pos, i) => {
      if (this.pickups.some(q => q.pile === i)) return;
      if ((this.scrapTimers[i] -= dt) > 0) return;
      this.pickups.push({
        id: this.nextId++,
        pos: copy(pos),
        vel: v3(),
        value: LEAD.scrap,
        rest: true,
        born: this.time,
        pile: i,
      });
    });
    this.pickups = this.pickups.filter(q => {
      if (!q.rest) {
        this.fall(q, dt);
        if (q.pos.y < (this.arena.melt ?? -Infinity)) return false;
        if (this.time - q.born < 0.45) return true;
      }
      for (const p of this.players) {
        if (!p.alive) continue;
        const far = Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z),
          near = far < (q.pile >= 0 ? 1.1 : 1.9),
          drawn = this.draws(p, q.pos);
        // What you threw away yourself isn't yours again until you have been out of reach of it.
        if (q.not === p.life) {
          if (near || drawn) continue;
          q.not = -1;
        }
        if ((near && q.pos.y > p.pos.y - 0.6 && q.pos.y < p.pos.y + 2) || drawn) {
          p.lead += q.value;
          this.stats[p.id].picked += q.value;
          if (q.pile >= 0) this.scrapTimers[q.pile] = LEAD.scrapRespawn;
          this.events.push({ t: 'pickup', p: p.id, pos: copy(q.pos), value: q.value });
          return false;
        }
      }
      return true;
    });
  }

  /** Whether lead lying there comes to them by itself. Not through walls. */
  private draws(p: Player, at: V3) {
    if (!this.tier(p, 'lodestone')) return false;
    const c = chestOf(p),
      d = dist(c, at);
    return d < ALLOY.lodestone.reach && !raycast(this.boxes, c, norm(sub(at, c)), d - 0.15);
  }

  // ---------------------------------------------------------------- movement

  private stepMove(p: Player, inp: Input, dt: number, frozen: boolean) {
    const fx = -Math.sin(p.yaw),
      fz = -Math.cos(p.yaw),
      rx = Math.cos(p.yaw),
      rz = -Math.sin(p.yaw);
    const l = Math.max(1, Math.hypot(inp.mx, inp.mz));
    let wx = (rx * inp.mx + fx * inp.mz) / l,
      wz = (rz * inp.mx + fz * inp.mz) / l;
    if (frozen || p.healing) wx = wz = 0;
    const wishing = Math.hypot(wx, wz) > 0.05;
    let hs = Math.hypot(p.vel.x, p.vel.z);

    // Slide: a burst of speed that bleeds off. Works from a sprint or a fast landing.
    if (!p.sliding && inp.crouch && !p.crouching && p.grounded && hs > MOVE.run + 0.4 && p.slideCd <= SOON) {
      p.sliding = true;
      p.slideTime = 0;
      this.stats[p.id].slides++;
      this.events.push({ t: 'slide', p: p.id });
    }
    if (p.sliding) {
      p.slideTime += dt;
      if (!p.grounded || hs < MOVE.slideEnd || (!inp.crouch && p.slideTime > MOVE.slideMin)) {
        p.sliding = false;
        p.slideCd =
          MOVE.slideCooldown * (this.tier(p, 'quicksilver') >= 2 ? ALLOY.quicksilver.slideCooldown : 1);
      }
    }
    const wantLow = p.sliding || ((inp.crouch || isLow(p.emote)) && p.grounded);
    const target = p.sliding ? MOVE.slide : wantLow ? MOVE.crouch : MOVE.stand;
    if (target <= p.height || this.free(p, p.pos.x, p.pos.y, p.pos.z, target)) p.height = target;
    p.crouching = !p.sliding && p.height < MOVE.stand;

    const busy = p.ads || p.healing > 0 || p.digging || !!p.forge || !!p.smelt || p.crouching;
    p.sprinting = inp.sprint && inp.mz > 0.3 && !busy && !p.sliding && p.sinceShot > 0.18 && wishing;

    // Sprint is a cap that climbs from running pace, so steering stays instant while speed builds.
    const sprint = Math.min(MOVE.sprint, Math.max(MOVE.run, hs + MOVE.sprintBuild * dt));
    const pace = this.pace(p);
    const max =
      pace *
      (p.crouching
        ? MOVE.crouchSpeed
        : p.digging
          ? MOVE.digSpeed
          : p.forge || p.smelt
            ? MOVE.forgeSpeed
            : p.ads
              ? MOVE.adsSpeed
              : p.sprinting
                ? sprint
                : MOVE.run);

    if (p.sliding) {
      const boost = p.slideTime < 0.12 && hs < MOVE.slideBoost * pace;
      // Steering bends a slide without adding speed, and pulling back cuts it short.
      const dx = p.vel.x / (hs || 1),
        dz = p.vel.z / (hs || 1),
        along = wx * dx + wz * dz;
      const next = Math.max(
        0,
        hs + (boost ? MOVE.slidePush : -MOVE.slideFriction + Math.min(0, along) * MOVE.slideBrake) * dt,
      );
      const x = p.vel.x + (wx - dx * along) * MOVE.slideSteer * dt,
        z = p.vel.z + (wz - dz * along) * MOVE.slideSteer * dt,
        k = next / (Math.hypot(x, z) || 1);
      p.vel.x = x * k;
      p.vel.z = z * k;
    } else if (p.grounded) {
      const tx = wx * max,
        tz = wz * max;
      const dx = tx - p.vel.x,
        dz = tz - p.vel.z,
        d = Math.hypot(dx, dz);
      const rate =
        hs > max + 0.5 && wishing
          ? MOVE.overspeedDecel + (hs - max) * 2.5
          : wishing
            ? MOVE.accel
            : MOVE.decel;
      const k = d > 0 ? Math.min(1, (rate * dt) / d) : 0;
      p.vel.x += dx * k;
      p.vel.z += dz * k;
    } else if (wishing) {
      // Air control steers but never bleeds speed earned from slides or shotgun jumps.
      const cap = Math.max(hs, max);
      p.vel.x += wx * MOVE.airAccel * dt;
      p.vel.z += wz * MOVE.airAccel * dt;
      const n = Math.hypot(p.vel.x, p.vel.z);
      if (n > cap) {
        p.vel.x *= cap / n;
        p.vel.z *= cap / n;
      }
    } else if (hs > 0 && hs <= MOVE.sprint * Math.max(1, pace) + 0.1) {
      // Only running speed: a shotgun jump or a slide off a ledge still carries you.
      const k = Math.max(0, 1 - (MOVE.airBrake * dt) / hs);
      p.vel.x *= k;
      p.vel.z *= k;
    }

    // Jump, with buffering and coyote time.
    if (inp.jump && !p.jumpHeld) p.jumpBuf = MOVE.jumpBuffer;
    p.jumpHeld = inp.jump;
    p.jumpBuf -= dt;
    p.airTime = p.grounded ? 0 : p.airTime + dt;
    if (p.grounded) p.stoodAt = p.pos.y;
    let jumped = false;
    if (p.jumpBuf > 0 && p.airTime < MOVE.coyote && p.vel.y <= 0.01 && !frozen && !p.healing) {
      p.vel.y = MOVE.jump * Math.sqrt(this.weight(p));
      p.jumpBuf = 0;
      p.airTime = MOVE.coyote;
      p.grounded = false;
      p.sliding = false;
      jumped = true;
      this.events.push({ t: 'jump', p: p.id });
    }
    // Hang a little at the top of a held jump: more margin for ledges without moving any.
    const apex = inp.jump && !p.grounded && Math.abs(p.vel.y) < MOVE.apexSpeed;
    const pull = apex ? MOVE.apexGravity : p.vel.y < 0 && !p.grounded ? MOVE.fallGravity : 1;
    p.vel.y -= MOVE.gravity * pull * dt;

    if (!p.grounded && wishing && !jumped && p.vel.y < 6.5 && this.tryMantle(p, wx, wz)) return;

    const wasGrounded = p.grounded;
    // Landing with your toes just under an edge still counts as landing on it.
    const step = wasGrounded ? MOVE.step : p.vel.y <= 0 ? MOVE.mantleMin : 0;
    this.moveAxis(p, 'x', p.vel.x * dt, step);
    this.moveAxis(p, 'z', p.vel.z * dt, step);

    const fall = p.vel.y;
    let ny = p.pos.y + p.vel.y * dt;
    p.grounded = false;
    for (const b of near(this.boxes, p.pos.x, p.pos.z)) {
      if (!overlaps(b, p.pos.x, ny, p.pos.z, MOVE.halfWidth, p.height)) continue;
      if (fall <= 0 && p.pos.y >= b.max.y - 0.02) {
        ny = b.max.y;
        p.vel.y = 0;
        p.grounded = true;
      } else if (fall > 0) {
        ny = Math.min(ny, b.min.y - p.height);
        p.vel.y = 0;
      }
    }
    p.pos.y = ny;
    // Hug the ground going down stairs instead of hopping off each step.
    if (!p.grounded && wasGrounded && !jumped && fall <= 0) {
      const g = this.groundBelow(p, MOVE.step + 0.05);
      if (g !== null) {
        p.pos.y = g;
        p.grounded = true;
        p.vel.y = 0;
      }
    }
    if (p.grounded && !wasGrounded && fall < -2) this.events.push({ t: 'land', p: p.id, speed: -fall });
    p.pos.x = clamp(p.pos.x, 0.3 - this.arena.half, this.arena.half - 0.3);
    p.pos.z = clamp(p.pos.z, 0.3 - this.arena.half, this.arena.half - 0.3);
  }

  private free(_p: Player, x: number, y: number, z: number, h: number) {
    return isFree(this.boxes, x, y, z, MOVE.halfWidth, h);
  }

  private groundBelow(p: Player, reach: number): number | null {
    let best: number | null = null;
    for (const b of near(this.boxes, p.pos.x, p.pos.z)) {
      if (b.max.y > p.pos.y + 0.001 || b.max.y < p.pos.y - reach) continue;
      if (p.pos.x + MOVE.halfWidth <= b.min.x || p.pos.x - MOVE.halfWidth >= b.max.x) continue;
      if (p.pos.z + MOVE.halfWidth <= b.min.z || p.pos.z - MOVE.halfWidth >= b.max.z) continue;
      if (b.turn) {
        const d = depth(b.turn, p.pos.x, p.pos.z, MOVE.halfWidth);
        if (d.du <= 0 || d.dw <= 0) continue;
      }
      if (best === null || b.max.y > best) best = b.max.y;
    }
    return best;
  }

  private moveAxis(p: Player, k: 'x' | 'z', d: number, step: number) {
    if (!d) return;
    const hw = MOVE.halfWidth;
    p.pos[k] += d;
    for (const b of near(this.boxes, p.pos.x, p.pos.z)) {
      if (!overlaps(b, p.pos.x, p.pos.y, p.pos.z, hw, p.height)) continue;
      const rise = b.max.y - p.pos.y;
      if (rise <= step && this.free(p, p.pos.x, b.max.y, p.pos.z, p.height)) {
        p.pos.y = b.max.y;
        continue;
      }
      if (b.turn) {
        this.slideOff(p, b.turn, k, d);
        continue;
      }
      p.pos[k] = d > 0 ? b.min[k] - hw : b.max[k] + hw;
      p.vel[k] = 0;
    }
  }

  /** Out by the nearest face, so you glide along a wall at any angle. Stops you if there is no room to. */
  private slideOff(p: Player, t: Turn, k: 'x' | 'z', d: number) {
    const at = depth(t, p.pos.x, p.pos.z, MOVE.halfWidth),
      long = at.du < at.dw,
      by = long ? at.du : at.dw,
      side = Math.sign(long ? at.u : at.w) || 1,
      nx = side * (long ? t.c : t.s),
      nz = side * (long ? -t.s : t.c);
    const x = p.pos.x + nx * by,
      z = p.pos.z + nz * by;
    if (!this.free(p, x, p.pos.y, z, p.height)) {
      p.pos[k] -= d;
      p.vel[k] = 0;
      return;
    }
    p.pos.x = x;
    p.pos.z = z;
    const into = Math.min(0, p.vel.x * nx + p.vel.z * nz);
    p.vel.x -= nx * into;
    p.vel.z -= nz * into;
  }

  /**
   * Climbing is for going up: on its own it only happens above where you jumped from, onto something higher still.
   * On the way down you fall past ledges, unless you press jump in the air to catch one.
   */
  private tryMantle(p: Player, wx: number, wz: number): boolean {
    const grab = p.jumpHeld && MOVE.jumpBuffer - p.jumpBuf < p.airTime;
    if (!grab && p.pos.y <= p.stoodAt) return false;
    const l = Math.hypot(wx, wz),
      dx = wx / l,
      dz = wz / l,
      hw = MOVE.halfWidth;
    const nx = p.pos.x + dx * 0.2,
      nz = p.pos.z + dz * 0.2;
    let top = -Infinity,
      square = 0;
    for (const b of near(this.boxes, p.pos.x, p.pos.z)) {
      if (b.max.y < top || !overlaps(b, nx, p.pos.y + 0.1, nz, hw, p.height)) continue;
      const at = facing(b, p.pos.x, p.pos.z, dx, dz);
      square = b.max.y > top ? at : Math.max(square, at);
      top = b.max.y;
    }
    if (square < MOVE.mantleFacing || (!grab && top - p.stoodAt < MOVE.mantleMin)) return false;
    const rise = top - p.pos.y;
    if (rise < MOVE.mantleMin || rise > MOVE.mantleMax) return false;
    if (top - p.stoodAt > MOVE.climb && rise > MOVE.mantleFree) return false;
    const to = v3(p.pos.x + dx * 0.6, top, p.pos.z + dz * 0.6);
    if (
      !this.free(p, to.x, to.y, to.z, MOVE.crouch) ||
      !isFree(this.boxes, p.pos.x, top, p.pos.z, hw * 0.8, MOVE.crouch)
    )
      return false;
    // Arrive fast, leave fast: low cover is a vault, not a stop.
    const speed = Math.max(0, p.vel.x * dx + p.vel.z * dz);
    const dur =
      (0.25 + rise * 0.16) *
      (rise < 1.3 ? 1 - 0.22 * clamp(speed / MOVE.sprint, 0, 1) : 1) *
      (this.tier(p, 'quicksilver') >= 2 ? ALLOY.quicksilver.climb : 1);
    p.mantle = { t: 0, dur, from: copy(p.pos), to, dir: v3(dx, 0, dz), speed };
    p.sliding = false;
    p.jumpBuf = 0;
    this.events.push({ t: 'mantle', p: p.id });
    return true;
  }

  private stepMantle(p: Player, inp: Input, dt: number) {
    const m = p.mantle!;
    // Press jump during a climb and you leave the top with one.
    if (inp.jump && !p.jumpHeld) p.jumpBuf = MOVE.jumpBuffer;
    p.jumpHeld = inp.jump;
    p.jumpBuf -= dt;
    m.t = Math.min(1, m.t + dt / m.dur);
    const up = climbUp(m.t);
    const fwd = clamp((m.t - 0.35) / 0.65, 0, 1) ** 1.5;
    p.pos = v3(
      m.from.x + (m.to.x - m.from.x) * fwd,
      m.from.y + (m.to.y - m.from.y) * up,
      m.from.z + (m.to.z - m.from.z) * fwd,
    );
    p.vel = v3();
    // Bent over the edge you are as small a target as you look, and upright again on top if there is room.
    const bent = m.to.y - p.pos.y < 0.5 && m.t > 0.14 && m.t < 0.7;
    if (bent) p.height = MOVE.crouch;
    else if (this.free(p, p.pos.x, p.pos.y, p.pos.z, MOVE.stand)) p.height = MOVE.stand;
    if (m.t < 1) return;
    p.mantle = null;
    p.grounded = true;
    p.airTime = 0;
    // Run on if you are still pushing that way. Otherwise stop on top rather than being thrown off the far side.
    const on =
      (Math.cos(p.yaw) * inp.mx - Math.sin(p.yaw) * inp.mz) * m.dir.x -
      (Math.sin(p.yaw) * inp.mx + Math.cos(p.yaw) * inp.mz) * m.dir.z;
    const out = on > 0.2 ? clamp(m.speed * 0.95, 4.5, MOVE.sprint) : 0;
    p.vel = v3(m.dir.x * out, 0, m.dir.z * out);
    if (!this.free(p, p.pos.x, p.pos.y, p.pos.z, p.height)) p.height = MOVE.crouch;
  }
}
