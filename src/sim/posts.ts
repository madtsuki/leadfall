import { type Arena, isFree, liveBoxes, raycast } from './arena';
import { ZONE } from './config';
import { copy, len, norm, sub, type V3, v3 } from './math';

const R = ZONE.radius,
  flat = (p: V3, q: V3) => Math.hypot(p.x - q.x, p.z - q.z),
  /** Quarter turns about the middle. Opposite ones follow each other. */
  turns = [
    (x: number, z: number) => v3(x, 0, z),
    (x: number, z: number) => v3(-x, 0, -z),
    (x: number, z: number) => v3(-z, 0, x),
    (x: number, z: number) => v3(z, 0, -x),
  ];

/** Places to stand in the ring around this one: on the floor, on low cover and on a deck. */
export function stands(a: Arena, at: V3): V3[] {
  const boxes = liveBoxes(a),
    out: V3[] = [];
  for (let k = 0; k < 13; k++) {
    const r = R * (!k ? 0 : k % 2 ? 0.5 : 0.9),
      t = (k / 12) * Math.PI * 2,
      x = at.x + Math.cos(t) * r,
      z = at.z + Math.sin(t) * r;
    for (const y of [0, 1.2, 2.4])
      if (isFree(boxes, x, y + 0.01, z, 0.35, 1.7) && !(y && isFree(boxes, x, y - 0.2, z, 0.1, 0.1)))
        out.push(v3(x, y, z));
  }
  return out;
}

/** How much of one point can be shot at from another: the share of clear lines from eyes to chests, both ways. */
export function inView(a: Arena, from: V3[], to: V3[]): number {
  const boxes = liveBoxes(a),
    clear = (p: V3, q: V3) => {
      const eye = v3(p.x, p.y + 1.55, p.z),
        way = sub(v3(q.x, q.y + 1.2, q.z), eye);
      return +!raycast(boxes, eye, norm(way), len(way));
    };
  let n = 0;
  for (const p of from) for (const q of to) n += clear(p, q) + clear(q, p);
  return n / (2 * from.length * to.length || 1);
}

const known = new WeakMap<Arena, Map<number, V3[]>>();

/**
 * Where the points are in domination: one in the middle, and one out on the floor with its turned copies, so no team has
 * the shorter walk. That one is the roomiest place, well clear of the others and of the starts, that they can't be shot
 * at from: otherwise whoever holds one point guards the next without leaving it. The middle one comes between the others.
 */
export function postsOf(a: Arena, teams: number): V3[] {
  const had = known.get(a) ?? new Map<number, V3[]>();
  known.set(a, had);
  if (!had.has(teams)) had.set(teams, find(a, teams));
  return had.get(teams)!.map(copy);
}

function find(a: Arena, teams: number): V3[] {
  const boxes = liveBoxes(a),
    mid = (a.points ?? []).find(p => Math.hypot(p.x, p.z) < 0.5) ?? v3(0, a.centre.y, 0),
    copies = turns.slice(0, teams === 2 ? 2 : 4),
    edge = Math.floor(a.half - R - 1),
    middle = stands(a, mid);
  const options: { ring: V3[]; score: number }[] = [];
  for (let x = teams === 2 ? -edge : 0; x <= edge; x++)
    for (let z = 0; z <= edge; z++) {
      const ring = copies.map(t => t(x, z)),
        gap = Math.min(flat(ring[0], mid), ...ring.slice(1).map(p => flat(ring[0], p)));
      if (gap < a.half * 0.45 || gap < R * 2 + 2) continue;
      if (!ring.every(p => isFree(boxes, p.x, 0.01, p.z, 0.45, 1.8))) continue;
      let room = 0;
      for (let k = 0; k < 24; k++) {
        const r = R * (k % 3 ? 0.85 : 0.45),
          t = (k / 24) * Math.PI * 2;
        room += +isFree(boxes, x + Math.cos(t) * r, 0.01, z + Math.sin(t) * r, 0.35, 1.8);
      }
      const starts = Math.min(...a.spawns.flatMap(s => ring.map(p => flat(s.pos, p))));
      options.push({
        ring,
        score: room / 24 + Math.min(gap / a.half, 0.75) - Math.max(0, 11 - starts) * 0.15,
      });
    }
  // Being seen only takes away from a score, so once the rest can't beat the best there is no need to look.
  options.sort((p, q) => q.score - p.score);
  let best: V3[] | null = null,
    top = -Infinity;
  for (const { ring, score } of options) {
    if (score <= top) break;
    const own = stands(a, ring[0]);
    let seen = inView(a, middle, own);
    for (const p of ring.slice(1))
      if (score - seen * 3 > top) seen = Math.max(seen, inView(a, own, stands(a, p)));
    if (score - seen * 3 <= top) continue;
    top = score - seen * 3;
    best = ring;
  }
  if (!best) return [copy(mid)];
  const half = best.length >> 1;
  return [...best.slice(0, half), mid, ...best.slice(half)];
}
