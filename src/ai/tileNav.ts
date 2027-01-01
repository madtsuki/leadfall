import { overlaps, tileOf } from '../sim/arena';
import { TILE } from '../sim/config';
import { type V3, v3 } from '../sim/math';
import type { Wall, World } from '../sim/world';

const SIZE = TILE.size,
  LAYERS = TILE.layers,
  /** One level above each layer, and one on top of a crate. */
  LEVELS = LAYERS + 2,
  /** What shooting out a whole block is worth in metres walked. */
  DIG = 6;
interface Spot extends V3 {
  c: number;
  k: number;
}

/**
 * Finds ways over, and through, ground that is being shot away. Level `k` is the space above layer `k - 1`: you can
 * stand in it if that layer is there, and it may itself be solid, which only makes it slower to get into. It reads the
 * match's own tiles, so it never has to be brought up to date. Answers the same questions as the grid other maps use.
 */
export class TileNav {
  readonly nodes: Spot[] = [];
  private n: number;
  private half: number;
  /** Which tile is in each place, or -1. */
  private at: Int32Array;
  /** The lowest level that is steel, in each column. */
  private steel: Uint8Array;
  private cost: Float32Array;
  private from: Int32Array;

  constructor(private w: World) {
    const { arena } = w,
      n = (this.n = Math.round((arena.half * 2) / SIZE)),
      nn = n * n,
      floor = Math.min(...arena.tiles!.map(b => b.min.y)),
      heights = Array.from({ length: LEVELS }, (_, k) => floor + k * TILE.tall);
    this.half = arena.half;
    heights[LAYERS + 1] = arena.tiles!.find(b => b.on !== undefined)?.max.y ?? heights[LAYERS] + 1.2;
    this.at = new Int32Array(nn * LEVELS).fill(-1);
    this.steel = new Uint8Array(nn).fill(99);
    this.cost = new Float32Array(nn * LEVELS);
    this.from = new Int32Array(nn * LEVELS);
    for (const b of arena.boxes) {
      const c = this.col((b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2),
        k = Math.max(0, Math.round((b.min.y - floor) / TILE.tall)),
        i = tileOf(b.wallId);
      if (i >= 0) this.at[k * nn + c] = i;
      else if (b.kind === 'block') this.steel[c] = k;
    }
    for (let k = 0; k < LEVELS; k++)
      for (let c = 0; c < nn; c++)
        this.nodes.push({
          ...v3(((c % n) + 0.5) * SIZE - this.half, heights[k], (Math.floor(c / n) + 0.5) * SIZE - this.half),
          c,
          k,
        });
  }
  /** The column at a place, or -1 outside the map. */
  private col(x: number, z: number) {
    const i = Math.floor((x + this.half) / SIZE),
      j = Math.floor((z + this.half) / SIZE);
    return i < 0 || j < 0 || i >= this.n || j >= this.n ? -1 : j * this.n + i;
  }
  private level(y: number) {
    let best = 0;
    for (let k = 1; k < LEVELS; k++)
      if (Math.abs(this.height(k) - y) < Math.abs(this.height(best) - y)) best = k;
    return best;
  }
  private height(k: number) {
    return this.nodes[k * this.n * this.n].y;
  }
  /** How much is left of what fills a place: nothing, or for steel, more than anyone has. */
  private left(c: number, k: number) {
    if (k < 0) return 0;
    if (k >= this.steel[c]) return Infinity;
    const i = this.at[k * this.n * this.n + c];
    return i < 0 ? 0 : this.w.tiles![i];
  }
  private stands(c: number, k: number) {
    return k > 0 && !this.left(c, k) && this.left(c, k - 1) > 0;
  }
  /** A place to make for, which may still have to be dug out. */
  private place(p: V3) {
    const c = this.col(p.x, p.z),
      k = c < 0 ? 0 : this.lands(c, this.level(p.y));
    return k > 0 && this.left(c, k) < Infinity ? k * this.n * this.n + c : this.nearestNode(p);
  }
  /** Where somebody making for a place would end up standing. */
  toward(p: V3): V3 {
    const q = this.nodes[this.place(p)];
    return q ? v3(q.x, q.y, q.z) : p;
  }
  /** That place itself, or null if nobody could ever stand there. */
  spot(p: V3): V3 | null {
    const c = this.col(p.x, p.z),
      k = this.level(p.y);
    if (c < 0 || k < 1 || !(this.left(c, k - 1) > 0) || this.left(c, k) === Infinity) return null;
    const q = this.nodes[k * this.n * this.n + c];
    return v3(q.x, q.y, q.z);
  }
  /** The top of the block somebody at this height would stand on there, or null if it has gone. */
  below(p: V3, y: number): V3 | null {
    const c = this.col(p.x, p.z),
      k = this.level(y);
    if (c < 0 || k < 1 || !this.left(c, k - 1) || this.left(c, k - 1) === Infinity) return null;
    const q = this.nodes[k * this.n * this.n + c];
    return v3(q.x, q.y, q.z);
  }
  /** How many blocks are in the way along a path. */
  digs(path: V3[]) {
    return path.filter((p, i) => i > 0 && this.blocking(path[i - 1], p)).length;
  }
  /** In the gap under a wall that divides the map. */
  underWall(p: V3) {
    const c = this.col(p.x, p.z);
    return c >= 0 && this.steel[c] > 0 && this.steel[c] < 99;
  }
  /** Under the ground, or down a hole. */
  deep(p: V3) {
    return p.y < this.height(LAYERS) - 1;
  }
  /** Everywhere there is to stand now. */
  standing() {
    return this.nodes.filter(q => this.stands(q.c, q.k));
  }
  private around(c: number) {
    const i = c % this.n,
      out: number[] = [];
    if (i > 0) out.push(c - 1);
    if (i < this.n - 1) out.push(c + 1);
    if (c >= this.n) out.push(c - this.n);
    if (c < this.n * (this.n - 1)) out.push(c + this.n);
    return out;
  }

  /** Whether stepping here means falling all the way down. */
  deadly(x: number, z: number, y: number) {
    const c = this.col(x, z);
    if (c < 0) return false;
    for (let k = this.level(y + 0.3); k >= 0; k--) if (this.left(c, k) > 0) return false;
    return true;
  }
  /** Layers left under somebody's feet. */
  depth(p: V3) {
    const c = this.col(p.x, p.z);
    if (c < 0) return 9;
    let n = 0;
    for (let k = this.level(p.y) - 1; k >= 0; k--) if (this.left(c, k) > 0) n++;
    return n;
  }
  /** The middle of the floor somebody stands on. */
  tile(p: V3): V3 {
    const mid = (v: number) => (Math.floor((v + this.half) / SIZE) + 0.5) * SIZE - this.half;
    return v3(mid(p.x), p.y, mid(p.z));
  }
  same(a: V3, b: V3) {
    return this.col(a.x, a.z) === this.col(b.x, b.z);
  }

  nearestNode(p: V3): number {
    const nn = this.n * this.n,
      c = this.col(
        Math.max(-this.half + 0.1, Math.min(this.half - 0.1, p.x)),
        Math.max(-this.half + 0.1, Math.min(this.half - 0.1, p.z)),
      ),
      ci = c % this.n,
      cj = Math.floor(c / this.n);
    let best = -1,
      low = 8;
    for (let j = Math.max(0, cj - 4); j <= Math.min(this.n - 1, cj + 4); j++)
      for (let i = Math.max(0, ci - 4); i <= Math.min(this.n - 1, ci + 4); i++)
        for (let k = 1; k < LEVELS; k++) {
          const at = j * this.n + i;
          if (!this.stands(at, k)) continue;
          const q = this.nodes[k * nn + at],
            dy = p.y - q.y,
            d = Math.hypot(q.x - p.x, q.z - p.z) + (dy < -0.5 ? 6 : Math.abs(dy) * 1.5);
          if (d < low) {
            low = d;
            best = k * nn + at;
          }
        }
    return best;
  }

  /** Where you come to rest stepping into a place, or 0 for the melt. */
  private lands(c: number, k: number) {
    while (k > 0 && !(this.left(c, k - 1) > 0)) k--;
    return k;
  }
  private dig(c: number, k: number) {
    const hp = this.left(c, k);
    return hp ? DIG * (0.3 + (0.7 * hp) / TILE.hp) : 0;
  }
  findPath(a: V3, b: V3, walls: Wall[]): V3[] {
    const nn = this.n * this.n,
      s = this.nearestNode(a),
      e = this.place(b);
    if (s < 0 || e < 0) return [];
    const { nodes, cost, from } = this,
      end = nodes[e],
      heap: number[] = [],
      rank: number[] = [];
    cost.fill(Infinity);
    from.fill(-1);
    const push = (id: number, f: number) => {
      let i = heap.length;
      for (; i > 0;) {
        const up = (i - 1) >> 1;
        if (rank[up] <= f) break;
        heap[i] = heap[up];
        rank[i] = rank[up];
        i = up;
      }
      heap[i] = id;
      rank[i] = f;
    };
    const pop = () => {
      const top = heap[0],
        id = heap.pop()!,
        f = rank.pop()!,
        n = heap.length;
      if (!n) return top;
      let i = 0;
      for (;;) {
        let d = i * 2 + 1;
        if (d >= n) break;
        if (d + 1 < n && rank[d + 1] < rank[d]) d++;
        if (rank[d] >= f) break;
        heap[i] = heap[d];
        rank[i] = rank[d];
        i = d;
      }
      heap[i] = id;
      rank[i] = f;
      return top;
    };
    const go = (id: number, c: number, k: number, more: number) => {
      const to = k * nn + c,
        // About to fall: only if there is nothing else.
        f = cost[id] + more + (this.left(c, k - 1) === 1 ? 12 : 0),
        q = nodes[to];
      if (!(f < cost[to])) return;
      cost[to] = f;
      from[to] = id;
      push(to, f + Math.hypot(q.x - end.x, q.z - end.z) + Math.abs(q.y - end.y));
    };
    cost[s] = 0;
    push(s, 0);
    const done = new Uint8Array(nodes.length);
    while (heap.length) {
      const id = pop();
      if (id === e) break;
      if (done[id]) continue;
      done[id] = 1;
      const { c, k } = nodes[id];
      // Through the floor underfoot.
      const down = this.lands(c, k - 1);
      if (down > 0) go(id, c, down, this.dig(c, k - 1) + 1);
      const ceiling = k + 1 < LEVELS ? this.dig(c, k + 1) : Infinity;
      for (const o of this.around(c)) {
        const ahead = this.dig(o, k),
          to = this.lands(o, k);
        if (to > 0 && ahead < Infinity && !(walls.length && this.walled(nodes[id], nodes[k * nn + o], walls)))
          go(id, o, to, SIZE + ahead);
        // Up onto the block beside, with room above you to rise into.
        if (ceiling < Infinity && this.left(o, k) > 0) {
          const over = this.dig(o, k + 1);
          if (over < Infinity && !(walls.length && this.walled(nodes[id], nodes[(k + 1) * nn + o], walls)))
            go(id, o, k + 1, SIZE + 4 + ceiling + over);
        }
      }
    }
    if (cost[e] === Infinity) return [];
    const out: V3[] = [];
    for (let id = e; id >= 0; id = from[id]) out.push(v3(nodes[id].x, nodes[id].y, nodes[id].z));
    return out.reverse();
  }
  /** Where to shoot to open the next step of a path, or null if it is open. */
  blocking(p: V3, next: V3): V3 | null {
    const c = this.col(p.x, p.z),
      o = this.col(next.x, next.z),
      k = this.level(p.y),
      to = this.level(next.y),
      solid = (q: number, l: number) => l < LEVELS && this.left(q, l) > 0 && this.left(q, l) < Infinity,
      spot = (q: number, l: number, up: number) => {
        const s = this.nodes[l * this.n * this.n + q];
        return v3(s.x, s.y + up, s.z);
      };
    if (c < 0 || o < 0) return null;
    if (c === o) return to < k && solid(c, k - 1) && this.lands(c, k - 1) > 0 ? spot(c, k, 0) : null;
    if (!this.around(c).includes(o)) return null;
    if (to <= k) return solid(o, k) ? spot(o, k, k === LAYERS ? 0.6 : 1) : null;
    return solid(c, k + 1) ? spot(c, k + 1, 0.5) : solid(o, k + 1) ? spot(o, k + 1, 0.9) : null;
  }
  private blocked(x: number, y: number, z: number, walls: Wall[]) {
    return walls.some(w => overlaps(w.box, x, y + 0.1, z, 0.34, 1.6));
  }
  private walled(a: V3, b: V3, walls: Wall[]) {
    const y = Math.max(a.y, b.y);
    return [0.25, 0.5, 0.75, 1].some(k =>
      this.blocked(a.x + (b.x - a.x) * k, y, a.z + (b.z - a.z) * k, walls),
    );
  }

  /** Can a body walk a straight line between two points without jumping, dropping or digging? */
  walkable(a: V3, b: V3, walls: Wall[]): boolean {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.25),
      k = this.level(a.y);
    if (Math.abs(b.y - a.y) > 0.45 || Math.abs(this.height(k) - a.y) > 0.45) return false;
    for (let i = 1; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n,
        z = a.z + ((b.z - a.z) * i) / n,
        c = this.col(x, z);
      if (c < 0 || !this.stands(c, k)) return false;
      for (const [dx, dz] of CORNERS) {
        const o = this.col(x + dx, z + dz);
        if (o >= 0 && this.left(o, k) > 0) return false;
      }
      if (walls.length && this.blocked(x, a.y, z, walls)) return false;
    }
    return true;
  }
}
const CORNERS = [
  [0.33, 0.33],
  [-0.33, 0.33],
  [0.33, -0.33],
  [-0.33, -0.33],
];

const made = new WeakMap<World, TileNav>();
/** Shared by every bot in the match. */
export function tileNavFor(w: World): TileNav {
  let nav = made.get(w);
  if (!nav) made.set(w, (nav = new TileNav(w)));
  return nav;
}
