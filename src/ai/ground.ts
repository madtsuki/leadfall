import { type Arena, type Box, raycast } from '../sim/arena';
import { dist, norm, sub, type V3, v3 } from '../sim/math';
import { navFor } from './nav';

/** Metres between the places it considers. */
const GRID = 1.5;
/** Directions it has looked in from each, and how far it looks. */
const WAYS = 16,
  FAR = 40;

/** A place to stand that bots weigh up against others. */
export interface Perch extends V3 {
  id: number;
}

export const clear = (boxes: Box[], a: V3, b: V3) => !raycast(boxes, a, norm(sub(b, a)), dist(a, b));

/**
 * What a map is like to fight on, read off its shape, so it holds for the made ones and the generated alike: places to
 * stand, and how far each can be seen from. Cast walls don't count here.
 */
export class Ground {
  readonly perches: Perch[] = [];
  private squares = new Map<number, Perch[]>();
  private views: (Float32Array | undefined)[] = [];

  constructor(readonly arena: Arena) {
    const taken = new Map<string, { at: V3; off: number }>();
    for (const n of navFor(arena).nodes) {
      const ix = Math.floor(n.x / GRID),
        iz = Math.floor(n.z / GRID),
        key = `${ix},${iz},${Math.round(n.y)}`,
        off = Math.hypot(n.x - (ix + 0.5) * GRID, n.z - (iz + 0.5) * GRID),
        had = taken.get(key);
      if (!had || off < had.off) taken.set(key, { at: n, off });
    }
    for (const { at } of taken.values()) {
      const p = { x: at.x, y: at.y, z: at.z, id: this.perches.length },
        key = this.square(at.x, at.z);
      this.perches.push(p);
      if (!this.squares.has(key)) this.squares.set(key, []);
      this.squares.get(key)!.push(p);
    }
  }
  private square(x: number, z: number, dx = 0, dz = 0) {
    return (Math.floor(x / 4) + dx + 500) * 1000 + Math.floor(z / 4) + dz + 500;
  }
  near(at: V3, r: number): Perch[] {
    const out: Perch[] = [],
      k = Math.ceil(r / 4);
    for (let dx = -k; dx <= k; dx++)
      for (let dz = -k; dz <= k; dz++)
        for (const p of this.squares.get(this.square(at.x, at.z, dx, dz)) ?? [])
          if (dist(p, at) < r) out.push(p);
    return out;
  }
  closest(at: V3): Perch | null {
    let best: Perch | null = null,
      low = Infinity;
    for (const p of this.near(at, 4)) {
      const d = dist(p, at);
      if (d < low) {
        low = d;
        best = p;
      }
    }
    return best;
  }
  /** How far there is a clear view each way round, worked out the first time it is asked for. */
  view(p: Perch): Float32Array {
    return (this.views[p.id] ??= Float32Array.from({ length: WAYS }, (_, i) => {
      const a = (i / WAYS) * Math.PI * 2;
      return (
        raycast(this.arena.boxes, v3(p.x, p.y + 1.4, p.z), v3(Math.sin(a), 0, Math.cos(a)), FAR)?.t ?? FAR
      );
    }));
  }
  /** About whether `to` shows from a perch: roughly right, and next to free. */
  shows(p: Perch, to: V3) {
    const a = Math.atan2(to.x - p.x, to.z - p.z),
      i = Math.round((a / (Math.PI * 2)) * WAYS + WAYS) % WAYS;
    return Math.hypot(to.x - p.x, to.z - p.z) < this.view(p)[i] + 0.5;
  }
  /** How much of the way round is open past 8 m, 0 to 1. */
  bare(p: Perch) {
    return this.view(p).reduce((n, d) => n + +(d > 8), 0) / WAYS;
  }
}

const made = new WeakMap<Arena, Ground>();
export function groundFor(a: Arena): Ground {
  let g = made.get(a);
  if (!g) made.set(a, (g = new Ground(a)));
  return g;
}
