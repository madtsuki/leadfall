import { type Cause, WEAPON_ORDER, type WeaponId } from '../sim/config';
import type { V3 } from '../sim/math';
import { type Alloy, ALLOYS } from '../sim/alloys';
import { BADGES, packBadges, unpackBadges } from '../sim/badges';
import type { Finish, FlagDid, Phase } from '../sim/world';
import type { Reader, Writer } from './bits';

/** Where one pellet ended up. */
export interface End {
  pos: V3;
  /** What it struck, if that was the map or a wall. */
  on: { normal: V3; metal: boolean; slug: number; wallId: number } | null;
}
export const SMALL = [
  'jump',
  'slide',
  'mantle',
  'equip',
  'forgeStart',
  'forgeCancel',
  'melt',
  'spawn',
  'dump',
] as const;

/** Things that happen once, in order. Every player gets every one, however bad their connection. */
export type Entry = { tick: number } & (
  | { t: 'volley'; p: number; weapon: WeaponId; seq: number; ends: End[] }
  | { t: 'swing'; p: number; seq: number; hit: boolean; on: { pos: V3; normal: V3; metal: boolean } | null }
  | {
      t: 'hit';
      from: number;
      to: number;
      dmg: number;
      head: boolean;
      pos: V3;
      dir: V3;
      clang: boolean;
      seq: number;
    }
  | ({ t: 'death'; p: number; by: number; pos: V3; dir: V3; force: number } & Finish)
  | { t: (typeof SMALL)[number]; p: number }
  | { t: 'land'; p: number; speed: number }
  | { t: 'forged'; p: number; weapon: WeaponId }
  | { t: 'dig'; p: number; pos: V3 }
  | { t: 'pickup'; p: number; pos: V3; value: number }
  | { t: 'alloy'; p: number; alloy: Alloy; tier: number }
  | { t: 'smelt'; p: number }
  | { t: 'wall'; p: number; id: number; pos: V3; yaw: number; full: number }
  | { t: 'wallGone'; id: number; pos: V3; yaw: number; mined: boolean }
  | { t: 'wallState'; id: number; hp: number; mined: number }
  | { t: 'slugsGone'; ids: number[] }
  | { t: 'drop'; id: number; pos: V3; vel: V3; value: number; rest: boolean; pile: number }
  | { t: 'settle'; id: number; pos: V3 }
  | { t: 'dropsGone'; ids: number[] }
  | { t: 'zone'; did: 'open' | 'held' | 'contested'; team: number }
  | { t: 'post'; i: number; team: number; from: number; by: number }
  | { t: 'flag'; did: FlagDid; team: number; by: number }
  | { t: 'phase'; phase: Phase; winner: number }
  | { t: 'clear' }
  | { t: 'tile'; id: number; hp: number }
  | { t: 'crumble' }
);
const KINDS = [
  'volley',
  'hit',
  'death',
  'small',
  'land',
  'forged',
  'dig',
  'pickup',
  'wall',
  'wallGone',
  'wallState',
  'slugsGone',
  'drop',
  'settle',
  'dropsGone',
  'zone',
  'phase',
  'clear',
  'tile',
  'crumble',
  'swing',
  'flag',
  'post',
  'alloy',
  'smelt',
] as const;
const CAUSES: Cause[] = [...WEAPON_ORDER, 'melee'];
const DID = ['open', 'held', 'contested'] as const,
  FLAG_DID = ['taken', 'dropped', 'back', 'scored'] as const,
  PHASES = ['countdown', 'live', 'over', 'matchOver'] as const;

const LOW = 4,
  HIGH = 20,
  D = new Float64Array(1),
  DU = new Uint32Array(D.buffer);
const f64 = (w: Writer, v: number) => {
  D[0] = v;
  w.u(DU[0], 32).u(DU[1], 32);
};
const rf64 = (r: Reader) => {
  DU[0] = r.u(32);
  DU[1] = r.u(32);
  return D[0];
};
const q = (v: number, lo: number, hi: number, bits: number) =>
  Math.round(((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (2 ** bits - 1));
const uq = (r: Reader, lo: number, hi: number, bits: number) =>
  lo + (r.u(bits) / (2 ** bits - 1)) * (hi - lo);

/** Reads and writes entries for a map of this size. */
export function codec(half: number) {
  // A little past the outer walls, and shots into the sky end 60 m out.
  const R = half + 64;
  const pos = (w: Writer, p: V3) => {
    const far = Math.max(Math.abs(p.x), Math.abs(p.z)) > half + 2 || p.y > HIGH || p.y < -LOW + 0.1;
    w.flag(far);
    if (far)
      w.u(q(p.x, -R, R, 14), 14)
        .u(q(p.y, -64, 64, 13), 13)
        .u(q(p.z, -R, R, 14), 14);
    else
      w.u(q(p.x, -half - 2, half + 2, 14), 14)
        .u(q(p.y, -LOW, HIGH, 12), 12)
        .u(q(p.z, -half - 2, half + 2, 14), 14);
  };
  const rpos = (r: Reader): V3 => {
    const far = r.flag();
    return far
      ? { x: uq(r, -R, R, 14), y: uq(r, -64, 64, 13), z: uq(r, -R, R, 14) }
      : { x: uq(r, -half - 2, half + 2, 14), y: uq(r, -LOW, HIGH, 12), z: uq(r, -half - 2, half + 2, 14) };
  };
  const dir = (w: Writer, d: V3) => {
    const flat = [d.x, d.y, d.z].findIndex(v => Math.abs(v) > 0.999);
    if (w.flag(flat >= 0)) w.u(flat, 2).flag([d.x, d.y, d.z][flat] < 0);
    else
      w.u(q(d.x, -1, 1, 8), 8)
        .u(q(d.y, -1, 1, 8), 8)
        .u(q(d.z, -1, 1, 8), 8);
  };
  const rdir = (r: Reader): V3 => {
    if (!r.flag()) return { x: uq(r, -1, 1, 8), y: uq(r, -1, 1, 8), z: uq(r, -1, 1, 8) };
    const k = r.u(2),
      s = r.flag() ? -1 : 1;
    return { x: k === 0 ? s : 0, y: k === 1 ? s : 0, z: k === 2 ? s : 0 };
  };
  const gun = (w: Writer, g: WeaponId) => w.u(WEAPON_ORDER.indexOf(g), 2);
  const rgun = (r: Reader) => WEAPON_ORDER[r.u(2)];
  const list = (w: Writer, ids: number[]) => {
    w.v(ids.length, 2);
    let was = 0;
    for (const i of ids) {
      w.s(i - was, 6);
      was = i;
    }
  };
  const rlist = (r: Reader) => {
    let was = 0;
    return Array.from({ length: Math.min(4000, r.v(2)) }, () => (was += r.s(6)));
  };

  function write(w: Writer, e: Entry) {
    const small = (SMALL as readonly string[]).indexOf(e.t),
      kind = small >= 0 ? 3 : (KINDS as readonly string[]).indexOf(e.t);
    w.u(kind, 5).u(e.tick & 255, 8);
    switch (e.t) {
      case 'volley': {
        w.u(e.p, 5).u(e.seq & 0xffff, 16);
        gun(w, e.weapon);
        w.u(e.ends.length, 4);
        let slug = 0;
        for (const x of e.ends) {
          pos(w, x.pos);
          if (!w.flag(!!x.on)) continue;
          dir(w, x.on!.normal);
          w.flag(x.on!.metal);
          if (w.flag(x.on!.slug > 0)) {
            w.s(x.on!.slug - slug, slug ? 2 : 7);
            slug = x.on!.slug;
          }
          if (w.flag(x.on!.wallId >= 0)) w.u(x.on!.wallId, 32);
        }
        break;
      }
      case 'hit':
        w.u(e.from, 5)
          .u(e.to, 5)
          .u(Math.min(1023, Math.round(e.dmg * 4)), 10)
          .u(e.seq & 0xffff, 16);
        w.flag(e.head);
        w.flag(e.clang);
        pos(w, e.pos);
        dir(w, e.dir);
        break;
      case 'death':
        w.u(e.p, 5)
          .u(e.by, 5)
          .u(q(e.force, 0, 32, 8), 8)
          .u(Math.min(127, e.run), 7)
          .u(CAUSES.indexOf(e.weapon), 3);
        w.flag(e.head);
        w.flag(!!e.fall);
        if (w.flag(e.badges.length > 0)) w.u(packBadges(e.badges), BADGES.length);
        pos(w, e.pos);
        dir(w, e.dir);
        break;
      case 'land':
        w.u(e.p, 5).u(q(e.speed, 0, 32, 6), 6);
        break;
      case 'forged':
        w.u(e.p, 5);
        gun(w, e.weapon);
        break;
      case 'alloy':
        w.u(e.p, 5).u(ALLOYS.indexOf(e.alloy), 3).u(e.tier, 2);
        break;
      case 'smelt':
        w.u(e.p, 5);
        break;
      case 'dig':
        w.u(e.p, 5);
        pos(w, e.pos);
        break;
      case 'pickup':
        w.u(e.p, 5).u(Math.min(4095, Math.round(e.value * 8)), 12);
        pos(w, e.pos);
        break;
      case 'wall':
        w.u(e.p, 5).u(e.id, 32).u(e.full, 8);
        for (const v of [e.pos.x, e.pos.y, e.pos.z, e.yaw]) f64(w, v);
        break;
      case 'wallGone':
        w.u(e.id, 32).f(e.yaw).flag(e.mined);
        pos(w, e.pos);
        break;
      case 'wallState':
        w.u(e.id, 32)
          .u(q(e.hp, 0, 255, 8), 8)
          .u(q(e.mined, 0, 1, 8), 8);
        break;
      case 'slugsGone':
      case 'dropsGone':
        list(w, e.ids);
        break;
      case 'drop':
        w.v(e.id, 7).u(Math.min(4095, Math.round(e.value * 8)), 12);
        w.flag(e.rest);
        if (w.flag(e.pile >= 0)) w.v(e.pile, 5);
        for (const v of [e.pos.x, e.pos.y, e.pos.z]) w.f(v);
        if (!e.rest) for (const v of [e.vel.x, e.vel.y, e.vel.z]) w.f(v);
        break;
      case 'settle':
        w.v(e.id, 7);
        pos(w, e.pos);
        break;
      case 'zone':
        w.u(DID.indexOf(e.did), 2).u(e.team + 1, 5);
        break;
      case 'post':
        w.u(e.i, 3)
          .u(e.team, 2)
          .u(e.from + 1, 3)
          .u(e.by, 5);
        break;
      case 'flag':
        w.u(FLAG_DID.indexOf(e.did), 2)
          .u(e.team, 2)
          .u(e.by + 1, 5);
        break;
      case 'phase':
        w.u(PHASES.indexOf(e.phase), 2).u(e.winner + 1, 5);
        break;
      case 'tile':
        w.v(e.id, 7).u(e.hp, 7);
        break;
      case 'clear':
      case 'crumble':
        break;
      case 'swing':
        w.u(e.p, 5).u(e.seq & 0xffff, 16);
        w.flag(e.hit);
        if (w.flag(!!e.on)) {
          pos(w, e.on!.pos);
          dir(w, e.on!.normal);
          w.flag(e.on!.metal);
        }
        break;
      default:
        w.u(small, 4).u((e as { p: number }).p, 5);
    }
  }

  /** `tick` is a moment near when it happened. */
  function read(r: Reader, near: number): Entry {
    const kind = KINDS[r.u(5)],
      low = r.u(8),
      d = (((low - near) % 256) + 256) % 256,
      tick = near + (d >= 128 ? d - 256 : d);
    switch (kind) {
      case 'volley': {
        const p = r.u(5),
          seq = r.u(16),
          weapon = rgun(r),
          n = r.u(4);
        let slug = 0;
        const ends = Array.from({ length: n }, (): End => {
          const at = rpos(r);
          if (!r.flag()) return { pos: at, on: null };
          const normal = rdir(r),
            metal = r.flag(),
            lodged = r.flag();
          if (lodged) slug += r.s(slug ? 2 : 7);
          return { pos: at, on: { normal, metal, slug: lodged ? slug : 0, wallId: r.flag() ? r.u(32) : -1 } };
        });
        return { tick, t: 'volley', p, weapon, seq, ends };
      }
      case 'hit': {
        const from = r.u(5),
          to = r.u(5),
          dmg = r.u(10) / 4,
          seq = r.u(16),
          head = r.flag(),
          clang = r.flag();
        return { tick, t: 'hit', from, to, dmg, seq, head, clang, pos: rpos(r), dir: rdir(r) };
      }
      case 'death': {
        const p = r.u(5),
          by = r.u(5),
          force = uq(r, 0, 32, 8),
          run = r.u(7),
          weapon = CAUSES[r.u(3)] ?? 'pistol',
          head = r.flag(),
          fall = r.flag(),
          badges = r.flag() ? unpackBadges(r.u(BADGES.length)) : [];
        return {
          tick,
          t: 'death',
          p,
          by,
          force,
          run,
          weapon,
          head,
          fall,
          badges,
          pos: rpos(r),
          dir: rdir(r),
        };
      }
      case 'small': {
        const t = SMALL[r.u(4)];
        return { tick, t, p: r.u(5) };
      }
      case 'land':
        return { tick, t: 'land', p: r.u(5), speed: uq(r, 0, 32, 6) };
      case 'forged':
        return { tick, t: 'forged', p: r.u(5), weapon: rgun(r) };
      case 'alloy':
        return { tick, t: 'alloy', p: r.u(5), alloy: ALLOYS[r.u(3)] ?? ALLOYS[0], tier: r.u(2) };
      case 'smelt':
        return { tick, t: 'smelt', p: r.u(5) };
      case 'dig':
        return { tick, t: 'dig', p: r.u(5), pos: rpos(r) };
      case 'pickup': {
        const p = r.u(5),
          value = r.u(12) / 8;
        return { tick, t: 'pickup', p, value, pos: rpos(r) };
      }
      case 'wall': {
        const p = r.u(5),
          id = r.u(32),
          full = r.u(8);
        return { tick, t: 'wall', p, id, full, pos: { x: rf64(r), y: rf64(r), z: rf64(r) }, yaw: rf64(r) };
      }
      case 'wallGone': {
        const id = r.u(32),
          yaw = r.f(),
          mined = r.flag();
        return { tick, t: 'wallGone', id, yaw, mined, pos: rpos(r) };
      }
      case 'wallState':
        return { tick, t: 'wallState', id: r.u(32), hp: uq(r, 0, 255, 8), mined: uq(r, 0, 1, 8) };
      case 'slugsGone':
      case 'dropsGone':
        return { tick, t: kind, ids: rlist(r) };
      case 'drop': {
        const id = r.v(7),
          value = r.u(12) / 8,
          rest = r.flag(),
          pile = r.flag() ? r.v(5) : -1,
          v = () => ({ x: r.f(), y: r.f(), z: r.f() }),
          at = v();
        return { tick, t: 'drop', id, value, rest, pile, pos: at, vel: rest ? { x: 0, y: 0, z: 0 } : v() };
      }
      case 'settle':
        return { tick, t: 'settle', id: r.v(7), pos: rpos(r) };
      case 'zone':
        return { tick, t: 'zone', did: DID[r.u(2)], team: r.u(5) - 1 };
      case 'post':
        return { tick, t: 'post', i: r.u(3), team: r.u(2), from: r.u(3) - 1, by: r.u(5) };
      case 'flag':
        return { tick, t: 'flag', did: FLAG_DID[r.u(2)], team: r.u(2), by: r.u(5) - 1 };
      case 'phase':
        return { tick, t: 'phase', phase: PHASES[r.u(2)], winner: r.u(5) - 1 };
      case 'tile':
        return { tick, t: 'tile', id: r.v(7), hp: r.u(7) };
      case 'clear':
      case 'crumble':
        return { tick, t: kind };
      case 'swing': {
        const p = r.u(5),
          seq = r.u(16),
          hit = r.flag(),
          on = r.flag() ? { pos: rpos(r), normal: rdir(r), metal: r.flag() } : null;
        return { tick, t: 'swing', p, seq, hit, on };
      }
      default:
        throw new RangeError('unknown entry');
    }
  }
  return { write, read };
}
