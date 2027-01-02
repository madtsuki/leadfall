import type { WeaponId } from '../sim/config';
import { LEAD, WEAPON_ORDER } from '../sim/config';
import { ALLOYS } from '../sim/alloys';
import { EMOTES } from '../sim/emotes';
import { emptyInput, type Input } from '../sim/world';
import { Reader, unwrap, Writer } from './bits';

/** One step of a player's input, numbered. */
export interface Command {
  seq: number;
  /** Which of your lives it was meant for: input from before you came back must not act after it. */
  life: number;
  /** The moment, in server ticks, at which you were seeing everyone else. Shots are judged against that. */
  view: number;
  input: Input;
}
/** What arrives: some commands (the newest, and older ones again in case they got lost) and what you have received. */
export interface Upload {
  match: number;
  got: number; // newest snapshot seen, -1 for none
  mask: number; // which of the 32 before it arrived
  commands: Command[];
}

const TURN = Math.PI * 2,
  ANGLE = 65536,
  AIM = 256; // steps per metre
const wrap16 = (a: number) => ((Math.round((a / TURN) * ANGLE) % ANGLE) + ANGLE) % ANGLE;
const near16 = (d: number) => (d > ANGLE / 2 ? d - ANGLE : d < -ANGLE / 2 ? d + ANGLE : d);
const reach = (v: number) => Math.min(131071, Math.max(-131072, Math.round(v * AIM)));
const BUTTONS = ['jump', 'sprint', 'crouch', 'fire', 'ads', 'heal', 'dig', 'melee'] as const,
  X = BUTTONS.length,
  Z = X + 2,
  STILL = (1 << X) | (1 << Z);
export const VIEW = 64;

/**
 * Rounds input to exactly what the server will receive. The player's machine acts on the rounded one too, so both
 * work from the same numbers and reach the same result.
 */
export function round(i: Input): Input {
  const o = { ...i };
  o.mx = Math.sign(Math.round(i.mx)) || 0; // never -0
  o.mz = Math.sign(Math.round(i.mz)) || 0;
  o.yaw = near16(wrap16(i.yaw)) * (TURN / ANGLE);
  o.pitch = near16(wrap16(i.pitch)) * (TURN / ANGLE);
  o.wallTurn = ((i.wallTurn % 8) + 8) % 8;
  o.dump = Math.min(100, Math.max(0, Math.round(i.dump / LEAD.dumpStep) * LEAD.dumpStep));
  o.aim = needsAim(i)
    ? { x: reach(i.aim.x) / AIM, y: reach(i.aim.y) / AIM, z: reach(i.aim.z) / AIM }
    : { x: 0, y: 0, z: 0 };
  return o;
}
const needsAim = (i: Input) => i.fire || (i.wall && i.wallAimed);
/** A blow goes the way you face, but it too is judged by what you saw. */
const needsView = (i: Input) => needsAim(i) || i.melee;
export const roundView = (v: number) => Math.max(0, Math.round(v * VIEW) / VIEW);

const held = (i: Input) =>
  BUTTONS.reduce((n, b, k) => n | (i[b] ? 1 << k : 0), 0) | ((i.mx + 1) << X) | ((i.mz + 1) << Z);

export function writeUpload(w: Writer, u: Upload) {
  w.u(u.match, 4);
  if (w.flag(u.got >= 0)) w.u(u.got & 0xffff, 16).u(u.mask, 32);
  w.u(u.commands.length, 5);
  if (!u.commands.length) return;
  w.u(u.commands[0].seq & 0xffff, 16);
  let was = { keys: STILL, yaw: 0, pitch: 0, life: -1 };
  for (const { input: i, life, view } of u.commands) {
    const now = { keys: held(i), yaw: wrap16(i.yaw), pitch: wrap16(i.pitch), life: life & 15 };
    if (w.flag(now.life !== was.life)) w.u(now.life, 4);
    if (w.flag(now.keys !== was.keys)) w.u(now.keys, Z + 2);
    if (w.flag(now.yaw !== was.yaw || now.pitch !== was.pitch))
      w.s(near16(now.yaw - was.yaw), 5).s(near16(now.pitch - was.pitch), 4);
    if (w.flag(!!i.select || i.wall || i.melt || !!i.dump || !!i.emote || !!i.alloy)) {
      w.u(i.select ? WEAPON_ORDER.indexOf(i.select) + 1 : 0, 3);
      w.flag(i.melt);
      if (w.flag(!!i.dump)) w.u(Math.round(i.dump / LEAD.dumpStep), 5);
      w.u(i.emote, 4);
      w.u(i.alloy, 3);
      if (w.flag(i.wall) && w.flag(i.wallAimed)) w.u(i.wallTurn, 3);
    }
    if (needsAim(i)) for (const k of ['x', 'y', 'z'] as const) w.u(reach(i.aim[k]) + 131072, 18);
    if (needsView(i)) w.u(Math.round(view * VIEW), 30);
    was = now;
  }
}

/** `last` is the newest command number received so far. */
export function readUpload(r: Reader, last: number, newest: number): Upload {
  const match = r.u(4);
  let got = -1,
    mask = 0;
  if (r.flag()) {
    got = unwrap(r.u(16), newest, 16);
    mask = r.u(32);
  }
  const n = r.u(5),
    commands: Command[] = [];
  if (!n) return { match, got, mask, commands };
  let seq = unwrap(r.u(16), last, 16),
    keys = STILL,
    yaw = 0,
    pitch = 0,
    life = 0;
  for (let k = 0; k < n; k++, seq++) {
    if (r.flag()) life = r.u(4);
    if (r.flag()) keys = r.u(Z + 2);
    if (r.flag()) {
      yaw = near16((((yaw + r.s(5)) % ANGLE) + ANGLE) % ANGLE);
      pitch = near16((((pitch + r.s(4)) % ANGLE) + ANGLE) % ANGLE);
    }
    const i = emptyInput();
    BUTTONS.forEach((b, q) => (i[b] = !!(keys & (1 << q))));
    i.mx = Math.min(1, ((keys >> X) & 3) - 1);
    i.mz = Math.min(1, ((keys >> Z) & 3) - 1);
    i.yaw = yaw * (TURN / ANGLE);
    // Nobody can look further up or down than the mouse allows.
    i.pitch = Math.min(1.36, Math.max(-1.36, pitch * (TURN / ANGLE)));
    if (r.flag()) {
      i.select = (WEAPON_ORDER[r.u(3) - 1] as WeaponId | undefined) ?? null;
      i.melt = r.flag();
      if (r.flag()) i.dump = Math.min(100, r.u(5) * LEAD.dumpStep);
      const emote = r.u(4);
      i.emote = emote <= EMOTES.length ? emote : 0;
      const alloy = r.u(3);
      i.alloy = alloy <= ALLOYS.length ? alloy : 0;
      i.wall = r.flag();
      if (i.wall && (i.wallAimed = r.flag())) i.wallTurn = r.u(3);
    }
    if (needsAim(i))
      i.aim = { x: (r.u(18) - 131072) / AIM, y: (r.u(18) - 131072) / AIM, z: (r.u(18) - 131072) / AIM };
    const view = needsView(i) ? r.u(30) / VIEW : 0;
    commands.push({ seq, life, view, input: i });
  }
  return { match, got, mask, commands };
}
