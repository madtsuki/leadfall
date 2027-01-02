import { type Arena, type Box, inTurn, isFree, liveBoxes, overlaps } from '../sim/arena';
import type { Wall } from '../sim/world';
import { type V3, v3 } from '../sim/math';

const CELL = 0.5,
  HW = 0.3;
/** What shooting a way through is worth in metres, for every half metre of it. */
const THROUGH = 5;
interface Node {
  x: number;
  y: number;
  z: number;
}
type Linked = Node & { links: { to: number; cost: number }[] };

export type Nav = ReturnType<typeof buildNav>;
const built = new WeakMap<Arena, Nav>();
/** Built once per map, on first use. */
export function navFor(a: Arena): Nav {
  let n = built.get(a);
  if (!n) built.set(a, (n = buildNav(a)));
  return n;
}

/** The slow part, on its own so a server can have it worked out on another thread. */
export interface NavGrid {
  /** x, y, z of each place to stand, one after the other. */
  spots: Float32Array;
  /** Which spots each grid square holds: square `c` has those from `first[c]` up to `first[c + 1]`. */
  first: Int32Array;
  /** Where each spot leads and what it costs, likewise. */
  from: Int32Array;
  to: Int32Array;
  cost: Float32Array;
}
export const giveNav = (a: Arena, grid: NavGrid) => void built.set(a, buildNav(a, grid));

export function navGrid(arena: Arena): NavGrid {
  // Thin walls that can be shot out count as open. Going through one that still stands costs more.
  const ARENA = arena.tiles
      ? liveBoxes({ half: arena.half, boxes: arena.boxes.filter(b => !b.plug) })
      : arena.boxes,
    HALF = arena.half,
    N = Math.floor((HALF * 2) / CELL);
  const nodes: Linked[] = [];
  const columns: number[][] = Array.from({ length: N * N }, () => []);
  const col = (ix: number, iz: number) =>
    ix < 0 || iz < 0 || ix >= N || iz >= N ? [] : columns[iz * N + ix];
  for (let iz = 0; iz < N; iz++)
    for (let ix = 0; ix < N; ix++) {
      const x = -HALF + (ix + 0.5) * CELL,
        z = -HALF + (iz + 0.5) * CELL;
      const tops = new Set<number>();
      for (const b of ARENA) {
        if (b.kind === 'bound' || x <= b.min.x || x >= b.max.x || z <= b.min.z || z >= b.max.z) continue;
        if (b.turn) {
          const { u, w } = inTurn(b.turn, x, z);
          if (Math.abs(u) >= b.turn.hx || Math.abs(w) >= b.turn.hz) continue;
        }
        tops.add(b.max.y);
      }
      for (const y of tops) {
        if (y > 3.5 || !isFree(ARENA, x, y + 0.46, z, HW, 1.36)) continue;
        columns[iz * N + ix].push(nodes.length);
        nodes.push({ x, y, z, links: [] });
      }
    }
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  for (let iz = 0; iz < N; iz++)
    for (let ix = 0; ix < N; ix++)
      for (const id of col(ix, iz)) {
        const a = nodes[id];
        for (const [dx, dz] of dirs) {
          let walked = false;
          for (const to of col(ix + dx, iz + dz)) {
            if (Math.abs(nodes[to].y - a.y) <= 0.45) {
              a.links.push({ to, cost: CELL });
              walked = true;
            }
          }
          if (walked) continue;
          // Bodies can't stand right against a ledge, so drops and mantles span up to 1.5 m.
          for (let s = 1; s <= 3; s++) {
            let found = false;
            for (const to of col(ix + dx * s, iz + dz * s)) {
              const b = nodes[to],
                dy = b.y - a.y,
                hi = Math.max(a.y, b.y);
              if (dy > 2.5 || Math.abs(dy) <= 0.45) continue;
              if (
                !isFree(ARENA, a.x, hi + 0.05, a.z, HW, 1.75) ||
                !isFree(ARENA, b.x, hi + 0.05, b.z, HW, 1.75)
              )
                continue;
              // Nothing may stand in between, such as a parapet along the edge.
              let clear = true;
              for (let q = 1; q < s * 2; q++)
                clear &&= isFree(
                  ARENA,
                  a.x + (b.x - a.x) * (q / (s * 2)),
                  hi + 0.05,
                  a.z + (b.z - a.z) * (q / (s * 2)),
                  HW,
                  1.75,
                );
              // Nor overhead: from under a bridge there is no way up through it.
              const low = dy > 0 ? a : b;
              clear &&= isFree(ARENA, low.x, low.y + 0.46, low.z, HW, hi + 1.75 - low.y - 0.46);
              if (!clear) continue;
              a.links.push({ to, cost: CELL * s + (dy > 0 ? 2.5 + dy : 0.3) });
              found = true;
            }
            if (found) break;
          }
        }
      }
  // Spots are numbered square by square already, so each square's are a run.
  const spots = new Float32Array(nodes.length * 3),
    first = new Int32Array(N * N + 1),
    from = new Int32Array(nodes.length + 1),
    links = nodes.flatMap(n => n.links),
    to = new Int32Array(links.length),
    cost = new Float32Array(links.length);
  columns.forEach((c, i) => (first[i + 1] = first[i] + c.length));
  nodes.forEach((n, i) => {
    spots.set([n.x, n.y, n.z], i * 3);
    from[i + 1] = from[i] + n.links.length;
  });
  links.forEach((l, i) => {
    to[i] = l.to;
    cost[i] = l.cost;
  });
  return { spots, first, from, to, cost };
}

function buildNav(arena: Arena, grid = navGrid(arena)) {
  const { spots, first, to, cost } = grid,
    HALF = arena.half,
    N = Math.floor((HALF * 2) / CELL),
    count = spots.length / 3;
  const nodes: Node[] = Array.from({ length: count }, (_, i) =>
    v3(spots[i * 3], spots[i * 3 + 1], spots[i * 3 + 2]),
  );
  const cellOf = (v: number) => Math.floor((v + HALF) / CELL);

  function nearestNode(p: V3): number {
    const cx = cellOf(p.x),
      cz = cellOf(p.z);
    let best = -1,
      bd = Infinity;
    // Keep looking past a node overhead: under a bridge, the floor beside you is where you are.
    for (let r = 0; r <= 3 && bd > 6; r++) {
      for (let iz = cz - r; iz <= cz + r; iz++)
        for (let ix = cx - r; ix <= cx + r; ix++) {
          if (ix < 0 || iz < 0 || ix >= N || iz >= N) continue;
          const c = iz * N + ix;
          for (let id = first[c]; id < first[c + 1]; id++) {
            const n = nodes[id],
              dy = p.y - n.y;
            const d = Math.hypot(n.x - p.x, n.z - p.z) + (dy < -0.5 ? 6 : Math.abs(dy) * 1.5);
            if (d < bd) {
              bd = d;
              best = id;
            }
          }
        }
    }
    return best;
  }

  const blocked = (id: number, walls: Wall[]) => {
    const n = nodes[id];
    return walls.some(w => overlaps(w.box, n.x, n.y + 0.1, n.z, 0.34, 1.6));
  };

  const g = new Float32Array(count),
    from = new Int32Array(count),
    /** Which search last set a spot's cost, and which last settled it, so nothing needs clearing between searches. */
    set = new Int32Array(count),
    done = new Int32Array(count),
    // What `toll` said of each place in this search: every neighbor asks again.
    fee = new Float64Array(count),
    asked = new Int32Array(count);
  let run = 0;

  /**
   * `toll` is what a place costs on top of the metres, for ways that keep out of somebody's sight. Never below 0. With one,
   * a way may come out up to 15% dearer than the best, for looking at far fewer places.
   */
  function findPath(a: V3, b: V3, walls: Wall[], plugs: Box[] = [], toll?: (at: Node) => number): V3[] {
    const s = nearestNode(a),
      e = nearestNode(b);
    if (s < 0 || e < 0) return [];
    run++;
    const goal = nodes[e];
    const h = (id: number) => Math.hypot(nodes[id].x - goal.x, nodes[id].z - goal.z);
    const heap: [number, number][] = [];
    const push = (f: number, id: number) => {
      let i = heap.push([f, id]) - 1;
      while (i > 0) {
        const q = (i - 1) >> 1;
        if (heap[q][0] <= heap[i][0]) break;
        [heap[q], heap[i]] = [heap[i], heap[q]];
        i = q;
      }
    };
    const pop = () => {
      const top = heap[0],
        last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        for (let i = 0; ;) {
          const l = i * 2 + 1,
            r = l + 1;
          let m = i;
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
          if (m === i) break;
          [heap[m], heap[i]] = [heap[i], heap[m]];
          i = m;
        }
      }
      return top[1];
    };
    g[s] = 0;
    from[s] = -1;
    set[s] = run;
    push(h(s), s);
    while (heap.length) {
      const id = pop();
      if (done[id] === run) continue;
      done[id] = run;
      if (id === e) break;
      for (let l = grid.from[id]; l < grid.from[id + 1]; l++) {
        const n = to[l];
        if (done[n] === run) continue;
        let c = g[id] + cost[l];
        for (const b of plugs) if (overlaps(b, nodes[n].x, nodes[n].y, nodes[n].z, 0, 1)) c += THROUGH;
        if (toll && !(set[n] === run && c >= g[n])) {
          if (asked[n] !== run) {
            asked[n] = run;
            fee[n] = toll(nodes[n]);
          }
          c += fee[n] * cost[l];
        }
        if ((set[n] === run && c >= g[n]) || (walls.length && blocked(n, walls))) continue;
        g[n] = c;
        set[n] = run;
        from[n] = id;
        push(c + h(n) * (toll ? 1.15 : 1), n);
      }
    }
    if (done[e] !== run) return [];
    const out: V3[] = [];
    for (let id = e; id >= 0; id = from[id]) out.push(v3(nodes[id].x, nodes[id].y, nodes[id].z));
    return out.reverse();
  }

  /** Can a body walk a straight line between two points without jumping or dropping? */
  function walkable(a: V3, b: V3, walls: Wall[]): boolean {
    const d = Math.hypot(b.x - a.x, b.z - a.z),
      n = Math.ceil(d / 0.25);
    let y = a.y;
    for (let i = 1; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n,
        z = a.z + ((b.z - a.z) * i) / n;
      const ix = cellOf(x),
        iz = cellOf(z);
      if (ix < 0 || iz < 0 || ix >= N || iz >= N) return false;
      const c = iz * N + ix;
      let id = first[c];
      while (id < first[c + 1] && Math.abs(nodes[id].y - y) > 0.45) id++;
      if (id === first[c + 1] || (walls.length && blocked(id, walls))) return false;
      y = nodes[id].y;
    }
    return true;
  }

  return { nodes: nodes as readonly Node[], nearestNode, findPath, walkable };
}
