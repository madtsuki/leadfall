import { MOVE, type WeaponId, WEAPON_ORDER } from '../sim/config';
import { lerp, wrapAngle } from '../sim/math';
import type { Player, World } from '../sim/world';
import type { Reader, Writer } from './bits';

/** Steps of the simulation between snapshots: 60 a second. */
export const STEP = 2;

/**
 * Everyone at one moment, as whole numbers. The server judges shots against these same rounded poses that players are
 * shown, so what looks like a hit is one.
 */
const WHEN = 0,
  LIFE = 1,
  X = 2,
  Y = 3,
  Z = 4,
  VX = 5,
  VY = 6,
  VZ = 7,
  YAW = 8,
  PITCH = 9,
  FLAGS = 10,
  HP = 11,
  HEAT = 12,
  HANDS = 13,
  CLIMB = 14,
  LEDGE = 15,
  /** What alloys do to them: see `extra`. */
  EXTRA = 16;
export const POSE = 17;
const FLAG = {
  alive: 1,
  low: 2,
  grounded: 4,
  sprinting: 8,
  crouching: 16,
  ads: 32,
  sliding: 64,
  digging: 128,
  healing: 256,
  safe: 512,
  mantle: 1024,
  hidden: 2048,
} as const;
const Y_LOW = 4,
  Y_STEP = 512,
  V_STEP = 8,
  YAWS = 4096,
  PITCHES = 128;

export interface Frame {
  /** Snapshot number. Its server tick is this times STEP. */
  n: number;
  poses: Int32Array;
  /** Scores and clocks. */
  score: Int32Array;
}

/** What is sent of someone a player has no way to see: that they are alive, and which life it is. */
export function maskPose(out: Int32Array, from: Int32Array, i: number) {
  const o = i * POSE;
  out.fill(0, o, o + POSE);
  out[o + LIFE] = from[o + LIFE];
  out[o + FLAGS] = (from[o + FLAGS] & FLAG.alive) | FLAG.hidden;
}

/** See-through, shielded, busy with an alloy, rushing, firing for free, and whether a headshot would be stopped. */
const extra = (p: Player) =>
  Math.round(p.veil * 15) |
  (clampQ(Math.ceil(p.shield), 63) << 4) |
  (p.smelt ? 1024 : 0) |
  (p.rush > 0 ? 2048 : 0) |
  (p.stoke > 0 ? 4096 : 0) |
  (p.helm ? 8192 : 0);

const span = (half: number) => half + 2;
const clampQ = (v: number, top: number) => Math.min(top, Math.max(0, Math.round(v)));

export function writePose(out: Int32Array, i: number, p: Player, half: number, late: number) {
  const o = i * POSE,
    s = 65535 / (2 * span(half));
  out[o + WHEN] = -late;
  out[o + LIFE] = p.life & 255;
  out[o + X] = clampQ((p.pos.x + span(half)) * s, 65535);
  out[o + Y] = clampQ((p.pos.y + Y_LOW) * Y_STEP, 16383);
  out[o + Z] = clampQ((p.pos.z + span(half)) * s, 65535);
  const v = (n: number) => Math.min(255, Math.max(-255, Math.round(n * V_STEP)));
  out[o + VX] = p.alive && !p.mantle ? v(p.vel.x) : 0;
  out[o + VY] = p.alive && !p.mantle && !p.grounded ? v(p.vel.y) : 0;
  out[o + VZ] = p.alive && !p.mantle ? v(p.vel.z) : 0;
  out[o + YAW] = ((Math.round((p.yaw / (Math.PI * 2)) * YAWS) % YAWS) + YAWS) % YAWS;
  out[o + PITCH] = Math.round(p.pitch * PITCHES);
  let f = 0;
  if (p.alive) f |= FLAG.alive;
  if (p.height < 1.5) f |= FLAG.low;
  for (const k of ['grounded', 'sprinting', 'crouching', 'ads', 'sliding', 'digging'] as const)
    if (p[k]) f |= FLAG[k];
  if (p.healing > 0) f |= FLAG.healing;
  if (p.safe > 0) f |= FLAG.safe;
  if (p.mantle) f |= FLAG.mantle;
  out[o + FLAGS] = f;
  out[o + HP] = clampQ(Math.ceil(p.hp), 127);
  out[o + HEAT] = Math.round(p.heat * 15);
  out[o + HANDS] =
    WEAPON_ORDER.indexOf(p.weapon) |
    (p.forge ? 4 | (WEAPON_ORDER.indexOf(p.forge.weapon) << 3) : 0) |
    (p.emote << 5);
  out[o + CLIMB] = p.mantle ? Math.round(p.mantle.t * 31) : 0;
  out[o + LEDGE] = p.mantle ? clampQ((p.mantle.to.y + Y_LOW) * Y_STEP, 16383) : 0;
  out[o + EXTRA] = extra(p);
}

/** Where a pose would be by now had it kept going: only the difference from that is sent. */
const ahead = (b: Int32Array, o: number, k: number, snaps: number, half: number) => {
  const dt = (snaps * STEP) / 120,
    s = k === Y ? Y_STEP : 65535 / (2 * span(half));
  return b[o + k] + Math.round((b[o + k + 3] / V_STEP) * dt * s);
};

/** One player's pose, as what changed since `a`, which is `gone` snapshots old. */
export function writeOne(w: Writer, a: Int32Array, b: Int32Array, i: number, gone: number, half: number) {
  const o = i * POSE,
    r = [X, Y, Z].map(k => b[o + k] - ahead(a, o, k, gone, half));
  const same = (k: number) => a[o + k] === b[o + k];
  let still = !r[0] && !r[1] && !r[2];
  for (let k = 0; still && k < POSE; k++) still = (k >= X && k <= Z) || same(k);
  if (w.flag(!still)) {
    if (w.flag(!!(r[0] || r[1] || r[2]))) w.s(r[0], 4).s(r[1], 3).s(r[2], 4);
    if (w.flag(!(same(VX) && same(VY) && same(VZ))))
      w.s(b[o + VX] - a[o + VX], 4)
        .s(b[o + VY] - a[o + VY], 3)
        .s(b[o + VZ] - a[o + VZ], 4);
    if (w.flag(!same(YAW) || !same(PITCH))) {
      const d = (((b[o + YAW] - a[o + YAW]) % YAWS) + YAWS) % YAWS;
      w.s(d >= YAWS / 2 ? d - YAWS : d, 4).s(b[o + PITCH] - a[o + PITCH], 3);
    }
    if (w.flag(!same(WHEN))) w.s(b[o + WHEN] - a[o + WHEN], 2);
    if (w.flag(!(same(LIFE) && same(FLAGS) && same(HP) && same(HEAT) && same(HANDS) && same(EXTRA)))) {
      if (w.flag(!same(LIFE))) w.u(b[o + LIFE], 8);
      if (w.flag(!same(FLAGS))) w.u(b[o + FLAGS], 12);
      if (w.flag(!same(HP))) w.u(b[o + HP], 7);
      if (w.flag(!same(HEAT))) w.u(b[o + HEAT], 4);
      if (w.flag(!same(HANDS))) w.u(b[o + HANDS], 9);
      if (w.flag(!same(EXTRA))) w.u(b[o + EXTRA], 14);
    }
    if (w.flag(!same(CLIMB) || !same(LEDGE))) w.u(b[o + CLIMB], 5).u(b[o + LEDGE], 14);
  }
}
export function readPoses(r: Reader, base: Frame | null, n: number, players: number, half: number) {
  const a = base?.poses ?? new Int32Array(players * POSE),
    b = new Int32Array(players * POSE),
    gone = base ? n - base.n : 0;
  for (let i = 0; i < players; i++) {
    const o = i * POSE;
    for (let k = 0; k < POSE; k++) b[o + k] = a[o + k];
    for (const k of [X, Y, Z]) b[o + k] = ahead(a, o, k, gone, half);
    if (!r.flag()) continue;
    if (r.flag()) {
      b[o + X] += r.s(4);
      b[o + Y] += r.s(3);
      b[o + Z] += r.s(4);
    }
    if (r.flag()) {
      b[o + VX] += r.s(4);
      b[o + VY] += r.s(3);
      b[o + VZ] += r.s(4);
    }
    if (r.flag()) {
      b[o + YAW] = (((b[o + YAW] + r.s(4)) % YAWS) + YAWS) % YAWS;
      b[o + PITCH] += r.s(3);
    }
    if (r.flag()) b[o + WHEN] += r.s(2);
    if (r.flag()) {
      if (r.flag()) b[o + LIFE] = r.u(8);
      if (r.flag()) b[o + FLAGS] = r.u(12);
      if (r.flag()) b[o + HP] = r.u(7);
      if (r.flag()) b[o + HEAT] = r.u(4);
      if (r.flag()) b[o + HANDS] = r.u(9);
      if (r.flag()) b[o + EXTRA] = r.u(14);
    }
    if (r.flag()) {
      b[o + CLIMB] = r.u(5);
      b[o + LEDGE] = r.u(14);
    }
  }
  return b;
}

/** Lists of whole numbers that rarely change: only the changed ones are sent. */
export function writeInts(w: Writer, base: Int32Array | null, now: Int32Array) {
  const at: number[] = [];
  now.forEach((v, i) => v !== (base?.[i] ?? 0) && at.push(i));
  if (!w.flag(at.length > 0)) return;
  w.v(at.length, 3);
  let was = -1;
  for (const i of at) {
    w.v(i - was - 1, 3).s(now[i] - (base?.[i] ?? 0), 5);
    was = i;
  }
}
export function readInts(r: Reader, base: Int32Array | null, size: number) {
  const out = base ? base.slice() : new Int32Array(size);
  if (!r.flag()) return out;
  let i = -1;
  for (let n = r.v(3); n > 0; n--) {
    i += r.v(3) + 1;
    if (i >= size) throw new RangeError('no such number');
    out[i] += r.s(5);
  }
  return out;
}

// ------------------------------------------------------------------ reading a moment back

/** A player at some moment between two snapshots. */
export interface Pose {
  life: number;
  alive: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  yaw: number;
  pitch: number;
  height: number;
  hp: number;
  flags: number;
  heat: number;
  weapon: WeaponId;
  forge: WeaponId | null;
  emote: number;
  climb: number;
  ledge: number;
  veil: number;
  shield: number;
  smelt: boolean;
  rush: boolean;
  stoke: boolean;
  helm: boolean;
}
export const has = (p: Pose, f: keyof typeof FLAG) => (p.flags & FLAG[f]) !== 0;
export const whenOf = (f: Frame, id: number) => f.n * STEP + f.poses[id * POSE + WHEN];
export const lifeOf = (f: Frame, id: number) => f.poses[id * POSE + LIFE];

/** A player exactly as they are in one snapshot. */
export function unpack(f: Frame, id: number, half: number): Pose {
  const o = id * POSE,
    q = f.poses,
    s = (2 * span(half)) / 65535,
    flags = q[o + FLAGS],
    hands = q[o + HANDS];
  return {
    life: q[o + LIFE],
    alive: (flags & FLAG.alive) !== 0,
    x: q[o + X] * s - span(half),
    y: q[o + Y] / Y_STEP - Y_LOW,
    z: q[o + Z] * s - span(half),
    vx: q[o + VX] / V_STEP,
    vy: q[o + VY] / V_STEP,
    vz: q[o + VZ] / V_STEP,
    yaw: (q[o + YAW] / YAWS) * Math.PI * 2,
    pitch: q[o + PITCH] / PITCHES,
    height: flags & FLAG.low ? MOVE.crouch : MOVE.stand,
    hp: q[o + HP],
    flags,
    heat: q[o + HEAT] / 15,
    weapon: WEAPON_ORDER[hands & 3],
    forge: hands & 4 ? WEAPON_ORDER[(hands >> 3) & 3] : null,
    emote: hands >> 5,
    climb: q[o + CLIMB] / 31,
    ledge: q[o + LEDGE] / Y_STEP - Y_LOW,
    veil: (q[o + EXTRA] & 15) / 15,
    shield: (q[o + EXTRA] >> 4) & 63,
    smelt: !!(q[o + EXTRA] & 1024),
    rush: !!(q[o + EXTRA] & 2048),
    stoke: !!(q[o + EXTRA] & 4096),
    helm: !!(q[o + EXTRA] & 8192),
  };
}

/** How long to guess ahead when nothing newer has come, in ticks. */
const GUESS = 9;

/**
 * Where a player was at a moment. `frames` are in order, oldest first. Both sides call this: the player's machine to
 * draw everyone, the server to judge a shot fired at what was drawn. Past the newest frame it carries on briefly.
 */
export function poseAt(
  frames: readonly Frame[],
  id: number,
  at: number,
  half: number,
): { pose: Pose; guess: number } | null {
  if (!frames.length) return null;
  let j = frames.length - 1;
  while (j > 0 && whenOf(frames[j], id) > at) j--;
  const a = frames[j],
    pose = unpack(a, id, half),
    ta = whenOf(a, id);
  // A stalled player repeats a moment: the last copy of it is the one to go on from.
  const b = frames[j + 1];
  if (!b) {
    const over = Math.max(0, at - ta),
      t = Math.min(GUESS, over) / 120;
    if (pose.alive && t > 0 && !has(pose, 'mantle')) {
      pose.x += pose.vx * t;
      pose.z += pose.vz * t;
      if (!has(pose, 'grounded')) pose.y += pose.vy * t;
    }
    return { pose, guess: over };
  }
  const tb = whenOf(b, id),
    k = tb > ta ? Math.min(1, Math.max(0, (at - ta) / (tb - ta))) : 1;
  if (lifeOf(a, id) !== lifeOf(b, id)) return { pose, guess: 0 };
  const q = unpack(b, id, half);
  // Just out of sight, or just back in it: there is nothing to move between.
  if (has(pose, 'hidden') || has(q, 'hidden')) return { pose, guess: 0 };
  pose.x = lerp(pose.x, q.x, k);
  pose.y = lerp(pose.y, q.y, k);
  pose.z = lerp(pose.z, q.z, k);
  pose.vx = lerp(pose.vx, q.vx, k);
  pose.vy = lerp(pose.vy, q.vy, k);
  pose.vz = lerp(pose.vz, q.vz, k);
  pose.yaw += wrapAngle(q.yaw - pose.yaw) * k;
  pose.pitch = lerp(pose.pitch, q.pitch, k);
  pose.veil = lerp(pose.veil, q.veil, k);
  if (has(pose, 'mantle') && has(q, 'mantle')) pose.climb = lerp(pose.climb, q.climb, k);
  return { pose, guess: 0 };
}

// ------------------------------------------------------------------ your own exact state

const CORE = [
  'yaw',
  'pitch',
  'height',
  'airTime',
  'stoodAt',
  'jumpBuf',
  'slideTime',
  'slideCd',
  'dumpCd',
  'hp',
  'lead',
  'cooldown',
  'swing',
  'swung',
  'bloom',
  'heat',
  'healing',
  'digT',
  'safe',
  'emote',
  'smelt',
  'smeltT',
  'shield',
  'rush',
  'stoke',
  'veil',
  'exposed',
] as const;
const YES = [
  'alive',
  'grounded',
  'jumpHeld',
  'sprinting',
  'crouching',
  'ads',
  'sliding',
  'triggerHeld',
  'digging',
  'helm',
] as const;
/** Every number that decides what you can do next, exact enough to carry on from. */
export const SELF = 6 + CORE.length + 1 + 1 + 1 + 4 + 2 + 11;
export function packSelf(p: Player, out = new Float32Array(SELF)) {
  let i = 0;
  for (const v of [p.pos, p.vel]) {
    out[i++] = v.x;
    out[i++] = v.y;
    out[i++] = v.z;
  }
  for (const k of CORE) out[i++] = p[k];
  out[i++] = Math.min(2, p.sinceShot);
  out[i++] = YES.reduce((n, k, b) => n | (p[k] ? 1 << b : 0), 0) | ((p.life & 255) << 12);
  out[i++] =
    WEAPON_ORDER.indexOf(p.weapon) |
    (WEAPON_ORDER.reduce((n, w, b) => n | (p.owned.has(w) ? 1 << b : 0), 0) << 2);
  for (const w of WEAPON_ORDER) out[i++] = Math.max(0, (p.readyAt[w] ?? 0) - p.clock);
  out[i++] = p.forge ? WEAPON_ORDER.indexOf(p.forge.weapon) + 1 : 0;
  out[i++] = p.forge?.t ?? 0;
  const m = p.mantle;
  for (const v of m
    ? [m.t, m.dur, m.speed, m.from.x, m.from.y, m.from.z, m.to.x, m.to.y, m.to.z, m.dir.x, m.dir.z]
    : [])
    out[i++] = v;
  if (!m) out.fill(0, i);
  return out;
}
export function unpackSelf(p: Player, s: Float32Array) {
  let i = 6;
  p.pos = { x: s[0], y: s[1], z: s[2] };
  p.vel = { x: s[3], y: s[4], z: s[5] };
  for (const k of CORE) p[k] = s[i++];
  p.sinceShot = s[i++];
  const yes = s[i++];
  YES.forEach((k, b) => (p[k] = !!(yes & (1 << b))));
  p.life = yes >> 12;
  const guns = s[i++];
  p.weapon = WEAPON_ORDER[guns & 3];
  p.owned = new Set(WEAPON_ORDER.filter((_, b) => (guns >> 2) & (1 << b)));
  p.clock = 0;
  p.readyAt = {};
  for (const w of WEAPON_ORDER) {
    if (s[i]) p.readyAt[w] = s[i];
    i++;
  }
  const f = s[i++],
    t = s[i++];
  p.forge = f ? { weapon: WEAPON_ORDER[f - 1], t } : null;
  p.mantle = s[i + 1]
    ? {
        t: s[i],
        dur: s[i + 1],
        speed: s[i + 2],
        from: { x: s[i + 3], y: s[i + 4], z: s[i + 5] },
        to: { x: s[i + 6], y: s[i + 7], z: s[i + 8] },
        dir: { x: s[i + 9], y: 0, z: s[i + 10] },
      }
    : null;
}
const bitsOf = (f: Float32Array) => new Uint32Array(f.buffer, f.byteOffset, f.length);
export function writeSelf(w: Writer, base: Float32Array | null, now: Float32Array) {
  const b = bitsOf(now),
    a = base ? bitsOf(base) : null;
  for (let g = 0; g < SELF; g += 6) {
    let any = false;
    for (let i = g; i < Math.min(SELF, g + 6); i++) any ||= b[i] !== (a?.[i] ?? 0);
    if (!w.flag(any)) continue;
    for (let i = g; i < Math.min(SELF, g + 6); i++) if (w.flag(b[i] !== (a?.[i] ?? 0))) w.u(b[i], 32);
  }
}
export function readSelf(r: Reader, base: Float32Array | null) {
  const out = base ? base.slice() : new Float32Array(SELF),
    b = bitsOf(out);
  for (let g = 0; g < SELF; g += 6)
    if (r.flag()) for (let i = g; i < Math.min(SELF, g + 6); i++) if (r.flag()) b[i] = r.u(32);
  return out;
}

// ------------------------------------------------------------------ scores and clocks

const PHASES = ['countdown', 'live', 'over', 'matchOver'] as const;
const NEVER = 0x7fffffff;
/** Moments rather than time left, so a running clock costs nothing to send. */
const ends = (tick: number, s: number) => (Number.isFinite(s) ? tick + Math.round(s * 120) : NEVER);
/** Places a flag can lie, to this part of a metre. */
const LIES = 32;
/** Steps in taking a point. */
const TAKEN = 60;
/** How many numbers it takes. */
export const scoreSize = (w: World) =>
  10 + w.teams * 2 + w.players.length * 6 + w.flags.length * 6 + w.posts.length * 2;
export function packScore(w: World, tick: number, back: (id: number) => number) {
  const n = w.players.length,
    out = new Int32Array(scoreSize(w));
  let i = 0;
  out[i++] = PHASES.indexOf(w.phase);
  out[i++] = w.phase === 'live' || w.phase === 'matchOver' ? 0 : ends(tick, w.phaseT);
  out[i++] = w.phase === 'live' || w.phase === 'countdown' ? ends(tick, w.timeLeft) : 0;
  // The clock only runs while the fight is on.
  if (w.phase === 'countdown') out[2] = Number.isFinite(w.timeLeft) ? Math.round(w.timeLeft * 120) : NEVER;
  out[i++] = w.round;
  out[i++] = w.lastWinner + 1;
  out[i++] = w.zone ? w.zone.i : 0;
  out[i++] = w.zone ? (w.phase === 'countdown' ? Math.round(w.zone.t * 120) : ends(tick, w.zone.t)) : 0;
  out[i++] = w.zone ? (w.zone.open ? 1 : 0) | (w.zone.contested ? 2 : 0) : 0;
  out[i++] = w.zone ? w.zone.team + 1 : 0;
  i++;
  for (let t = 0; t < w.teams; t++) out[i++] = w.wins[t];
  for (let t = 0; t < w.teams; t++) out[i++] = Math.floor(w.points[t] * 10 + 1e-6);
  for (let p = 0; p < n; p++) {
    out[i++] = w.kills[p];
    out[i++] = w.deaths[p];
    out[i++] = Number.isFinite(w.livesLeft[p]) ? w.livesLeft[p] : NEVER;
    out[i++] = w.players[p].alive ? 0 : ends(tick, back(p));
    out[i++] = Math.floor(w.ore[p]);
    out[i++] = w.builds[p];
  }
  for (const f of w.flags) {
    // On its stand or on somebody's back, where it is goes without saying.
    const lies = f.away && f.by < 0;
    out[i++] = f.by + 1;
    out[i++] = f.away ? 1 : 0;
    for (const v of [f.pos.x, f.pos.y, f.pos.z]) out[i++] = lies ? Math.round(v * LIES) : 0;
    out[i++] = lies ? ends(tick, f.t) : 0;
  }
  for (const q of w.posts) {
    out[i++] = (q.team + 1) | ((q.by + 1) << 3) | (q.contested ? 64 : 0);
    out[i++] = Math.round(q.k * TAKEN);
  }
  return out;
}
export interface Score {
  phase: World['phase'];
  phaseEnds: number;
  timeEnds: number;
  round: number;
  lastWinner: number;
  zone: { i: number; ends: number; open: boolean; contested: boolean; team: number };
  wins: number[];
  points: number[];
  players: { kills: number; deaths: number; lives: number; back: number; ore: number; build: number }[];
  flags: { by: number; away: boolean; x: number; y: number; z: number; ends: number }[];
  posts: { team: number; by: number; contested: boolean; k: number }[];
}
export function readScore(
  s: Int32Array,
  teams: number,
  players: number,
  flags: number,
  posts: number,
): Score {
  const end = (v: number) => (v === NEVER ? Infinity : v);
  let i = 10;
  return {
    phase: PHASES[s[0]] ?? 'countdown',
    phaseEnds: s[1],
    timeEnds: end(s[2]),
    round: s[3],
    lastWinner: s[4] - 1,
    zone: { i: s[5], ends: s[6], open: !!(s[7] & 1), contested: !!(s[7] & 2), team: s[8] - 1 },
    wins: Array.from({ length: teams }, () => s[i++]),
    points: Array.from({ length: teams }, () => s[i++] / 10),
    players: Array.from({ length: players }, () => ({
      kills: s[i++],
      deaths: s[i++],
      lives: end(s[i++]),
      back: end(s[i++]),
      ore: s[i++],
      build: s[i++],
    })),
    flags: Array.from({ length: flags }, () => ({
      by: s[i++] - 1,
      away: !!s[i++],
      x: s[i++] / LIES,
      y: s[i++] / LIES,
      z: s[i++] / LIES,
      ends: s[i++],
    })),
    posts: Array.from({ length: posts }, () => {
      const how = s[i++];
      return { team: (how & 7) - 1, by: ((how >> 3) & 7) - 1, contested: !!(how & 64), k: s[i++] / TAKEN };
    }),
  };
}
