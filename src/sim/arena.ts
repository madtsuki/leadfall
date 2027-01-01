import { type V3, v3 } from './math';

export interface Box {
  min: V3;
  max: V3;
  kind: 'floor' | 'bound' | 'block' | 'platform' | 'stair' | 'wall' | 'tile' | 'melt';
  wallId?: number;
  /** For a tile: the one it stands on, and goes down with. */
  on?: number;
  /** For a tile: a thin wall with a way behind it, which bots may go through. */
  plug?: boolean;
  /** Set on boxes that aren't square to the map. `min` and `max` are then only the space around it. */
  turn?: Turn;
}
/** A box about its middle, turned by `yaw`: its long side runs left to right for someone facing that way. */
export interface Turn {
  x: number;
  z: number;
  hx: number;
  hz: number;
  c: number;
  s: number;
}
export function turned(
  x: number,
  y: number,
  z: number,
  hx: number,
  h: number,
  hz: number,
  yaw: number,
  kind: Box['kind'] = 'wall',
): Box {
  const c = Math.cos(yaw),
    s = Math.sin(yaw),
    ex = hx * Math.abs(c) + hz * Math.abs(s),
    ez = hx * Math.abs(s) + hz * Math.abs(c);
  return {
    kind,
    min: v3(x - ex, y, z - ez),
    max: v3(x + ex, y + h, z + ez),
    turn: { x, z, hx, hz, c, s },
  };
}
/** A map position as the turned box sees it. */
export const inTurn = (t: Turn, x: number, z: number) => ({
  u: (x - t.x) * t.c - (z - t.z) * t.s,
  w: (x - t.x) * t.s + (z - t.z) * t.c,
});
/** How deep a square body is in a turned box, on its long and short sides. Not touching if either is 0 or less. */
export function depth(t: Turn, x: number, z: number, hw: number) {
  const { u, w } = inTurn(t, x, z),
    r = hw * (Math.abs(t.c) + Math.abs(t.s));
  return { u, w, du: t.hx + r - Math.abs(u), dw: t.hz + r - Math.abs(w) };
}
function meets(t: Turn, x: number, z: number, hw: number, eps: number) {
  const d = depth(t, x, z, hw);
  return d.du > eps && d.dw > eps;
}
/** How squarely a push points at the side of a box you are next to: 1 is straight at it, 0 is along it. */
export function facing(b: Box, x: number, z: number, dx: number, dz: number) {
  const t = b.turn ?? {
      x: (b.min.x + b.max.x) / 2,
      z: (b.min.z + b.max.z) / 2,
      c: 1,
      s: 0,
      hx: (b.max.x - b.min.x) / 2,
      hz: (b.max.z - b.min.z) / 2,
    },
    { u, w } = inTurn(t, x, z),
    out = Math.abs(u) - t.hx - (Math.abs(w) - t.hz),
    byU = -Math.sign(u) * (dx * t.c - dz * t.s),
    byW = -Math.sign(w) * (dx * t.s + dz * t.c);
  // At a corner either side will do.
  return Math.abs(out) < 0.05 ? Math.max(byU, byW) : out > 0 ? byU : byW;
}

/** Tiles are numbered far above any wall, so lead stuck in either can say where it is in one number. */
const TILES = 0xc0000000;
export const tileId = (i: number) => TILES + i;
/** Which tile a wall number means, or -1. */
export const tileOf = (id: number | undefined) => (id !== undefined && id >= TILES ? id - TILES : -1);

export interface Spawn {
  pos: V3;
  yaw: number;
  team: number; // -1: anyone
}
export interface Arena {
  half: number; // from the centre to each outer wall
  boxes: Box[];
  spawns: Spawn[];
  scrap: V3[]; // where loose lead keeps turning up
  centre: V3;
  /** Where team players come back, and the spots a rotating point moves between. Only on maps made for teams. */
  open?: Spawn[];
  points?: V3[];
  /** The boxes that can be shot away, by tile number: a whole floor over a melt, or a few marked patches. In `boxes` too. */
  tiles?: Box[];
  /** Anyone lower than this is gone. */
  melt?: number;
  /** Where each team's flag stands. Maps without these have them worked out from the starts. */
  flags?: V3[];
}
/** The ground itself is made to be dug through, not just a patch here and there. */
export const isDeep = (a: Pick<Arena, 'melt'>) => a.melt !== undefined;
/** As much of a map as standing and shooting need. */
export type Ground = Pick<Arena, 'half' | 'boxes'>;

const HALF = 24;

export const mk = (
  kind: Box['kind'],
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
): Box => ({
  kind,
  min: v3(x - w / 2, y, z - d / 2),
  max: v3(x + w / 2, y + h, z + d / 2),
});

/** Arena is 180° rotationally symmetric, so neither spawn has an edge. */
function build(): Box[] {
  const out: Box[] = [
    mk('floor', 0, -1, 0, HALF * 2, 1, HALF * 2),
    mk('bound', 0, 0, HALF + 0.5, HALF * 2 + 2, 6, 1),
    mk('bound', 0, 0, -HALF - 0.5, HALF * 2 + 2, 6, 1),
    mk('bound', HALF + 0.5, 0, 0, 1, 6, HALF * 2),
    mk('bound', -HALF - 0.5, 0, 0, 1, 6, HALF * 2),
    // The middle has a passage through it from side to side, closed off until somebody shoots their way in.
    mk('platform', 0, 2.1, 0, 2.5, 0.3, 2),
    mk('block', 0, 2.4, 0, 1.5, 3.2, 1.5),
  ];
  const half: Box[] = [
    mk('platform', 0, 0, 2.5, 8, 2.4, 3),
    mk('platform', 3.625, 2.1, 0, 0.75, 0.3, 2),
    // centre: parapet and a crate to hop up from
    mk('block', 2.75, 2.4, 3.8, 2.5, 1.2, 0.4),
    mk('block', 5, 0, -1.5, 2, 1.2, 2),
    // side ledge, joined to the centre by a bridge you can run under
    mk('platform', 20.5, 0, 6, 7, 2.4, 8),
    mk('platform', 10.5, 2.1, 3, 13, 0.3, 2),
    mk('block', 17.3, 2.4, 7.5, 0.4, 1.2, 3),
    // cover
    mk('block', 12, 0, -2.5, 2, 3.2, 4),
    mk('block', 9, 0, 7, 3, 1.2, 1),
    mk('block', 6.5, 0, 13, 1, 3.2, 4),
    mk('block', 12.5, 0, 13, 2, 1.2, 2),
    mk('block', 14, 0, 14.5, 2, 2.2, 2),
    mk('block', 0, 0, 14, 5, 2.4, 1),
    mk('block', -7, 0, 12, 3, 1.2, 1),
    mk('block', -11.5, 0, 9, 1, 3.2, 5),
    mk('block', -16.5, 0, 14, 3, 1.2, 3),
    mk('block', -18, 0, 5, 2, 1.2, 1),
  ];
  for (let i = 0; i < 7; i++) {
    const h = 2.1 - i * 0.3;
    half.push(mk('stair', -2, 0, 4.25 + i * 0.5, 4, h, 0.5));
    half.push(mk('stair', 20, 0, 10.25 + i * 0.5, 3, h, 0.5));
  }
  for (const b of half) {
    out.push(b, { kind: b.kind, min: v3(-b.max.x, b.min.y, -b.max.z), max: v3(-b.min.x, b.max.y, -b.min.z) });
  }
  return out;
}

/** Patches that can be shot out: a way into the passage at each end, and a piece of its roof that somebody may be standing on. */
const PATCHES: Box[] = [1, -1]
  .flatMap(k => [
    { ...mk('tile', k * 3.8, 0, 0, 0.4, 2.1, 2), plug: true },
    mk('tile', k * 2.25, 2.1, 0, 2, 0.3, 2),
  ])
  .map((b, i) => ({ ...b, wallId: tileId(i) }));

/** The hand-made duel arena, and the yardstick for generated ones. */
export const FOUNDRY: Arena = {
  half: HALF,
  boxes: [...build(), ...PATCHES],
  tiles: PATCHES,
  spawns: [
    { pos: v3(0, 0, 19), yaw: 0, team: 0 },
    { pos: v3(0, 0, -19), yaw: Math.PI, team: 1 },
  ],
  scrap: [
    v3(0, 2.4, 2),
    v3(0, 2.4, -2),
    v3(21, 2.4, 4),
    v3(-21, 2.4, -4),
    v3(10, 0, 10.5),
    v3(-10, 0, -10.5),
    v3(-15, 0, 9),
    v3(15, 0, -9),
  ],
  centre: v3(0, 2.4, 2),
};

export const overlaps = (b: Box, x: number, y: number, z: number, hw: number, h: number, eps = 1e-4) =>
  x + hw > b.min.x + eps &&
  x - hw < b.max.x - eps &&
  z + hw > b.min.z + eps &&
  z - hw < b.max.z - eps &&
  y + h > b.min.y + eps &&
  y < b.max.y - eps &&
  (!b.turn || meets(b.turn, x, z, hw, eps));

/**
 * A coarse grid over a map's fixed boxes. Queries look only at the few boxes near them instead of the whole map.
 * Boxes are filed a metre wider than they are, so anything within a metre of a point is in that point's own cell.
 */
interface Grid {
  half: number;
  n: number;
  cells: Box[][];
  fixed: number; // how many boxes at the front of the list are filed
}
const CELL = 4,
  PAD = 1;
const grids = new WeakMap<Box[], Grid>();

function gridOf(a: Ground): Grid {
  let g = grids.get(a.boxes);
  if (!g) {
    const n = Math.ceil((a.half * 2) / CELL);
    g = { half: a.half, n, cells: Array.from({ length: n * n }, () => []), fixed: a.boxes.length };
    for (const b of a.boxes) for (const c of cellsOf(g, b)) g.cells[c].push(b);
    grids.set(a.boxes, g);
  }
  return g;
}
function cellsOf({ half, n }: Grid, b: Box) {
  const at = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + half) / CELL))),
    out: number[] = [];
  for (let j = at(b.min.z - PAD); j <= at(b.max.z + PAD); j++)
    for (let i = at(b.min.x - PAD); i <= at(b.max.x + PAD); i++) out.push(j * n + i);
  return out;
}
/** The same ground with one box gone. Only the cells it was in are filed again. */
export function without(a: Ground, gone: Box): Ground {
  const g = gridOf(a),
    cells = g.cells.slice(),
    boxes = a.boxes.filter(b => b !== gone);
  for (const c of cellsOf(g, gone)) cells[c] = cells[c].filter(b => b !== gone);
  grids.set(boxes, { ...g, cells, fixed: boxes.length });
  return { half: a.half, boxes };
}

/** The box list for a live match: a copy that walls can be added to, sharing the map's grid. */
export function liveBoxes(a: Ground, walls: Box[] = []): Box[] {
  const g = gridOf(a),
    out = [...a.boxes, ...walls];
  grids.set(out, g);
  return out;
}

const NONE: Box[] = [];
/** Every box that could touch something within a metre of this point. */
export function near(boxes: Box[], x: number, z: number): Box[] {
  const g = grids.get(boxes);
  if (!g) return boxes;
  const i = Math.floor((x + g.half) / CELL),
    j = Math.floor((z + g.half) / CELL);
  if (i < 0 || j < 0 || i >= g.n || j >= g.n) return boxes;
  const cell = g.cells[j * g.n + i] ?? NONE;
  return boxes.length > g.fixed ? cell.concat(boxes.slice(g.fixed)) : cell;
}

export const isFree = (boxes: Box[], x: number, y: number, z: number, hw: number, h: number) => {
  for (const b of near(boxes, x, z)) if (overlaps(b, x, y, z, hw, h)) return false;
  return true;
};

export interface RayHit {
  t: number;
  box: Box;
  normal: V3;
}

/** `dir` must be normalised. Walks the grid cell by cell and stops at the first cell with a hit inside it. */
export function raycast(boxes: Box[], o: V3, dir: V3, max: number): RayHit | null {
  const g = grids.get(boxes);
  let i = g ? Math.floor((o.x + g.half) / CELL) : 0,
    j = g ? Math.floor((o.z + g.half) / CELL) : 0;
  if (!g || i < 0 || j < 0 || i >= g.n || j >= g.n) return rayList(boxes, 0, o, dir, max, null);
  let best = boxes.length > g.fixed ? rayList(boxes, g.fixed, o, dir, max, null) : null;
  const si = dir.x > 0 ? 1 : -1,
    sj = dir.z > 0 ? 1 : -1,
    di = Math.abs(dir.x) < 1e-9 ? Infinity : CELL / Math.abs(dir.x),
    dj = Math.abs(dir.z) < 1e-9 ? Infinity : CELL / Math.abs(dir.z);
  let ti = di === Infinity ? Infinity : ((i + (si > 0 ? 1 : 0)) * CELL - g.half - o.x) / dir.x,
    tj = dj === Infinity ? Infinity : ((j + (sj > 0 ? 1 : 0)) * CELL - g.half - o.z) / dir.z;
  for (;;) {
    const out = Math.min(ti, tj);
    best = rayList(g.cells[j * g.n + i], 0, o, dir, max, best);
    if ((best && best.t <= out) || out > max) return best;
    if (ti < tj) {
      i += si;
      ti += di;
    } else {
      j += sj;
      tj += dj;
    }
    // Past the outer wall only what the last cell already held can be hit.
    if (i < 0 || j < 0 || i >= g.n || j >= g.n) return best;
  }
}

function rayList(
  list: Box[],
  start: number,
  o: V3,
  dir: V3,
  max: number,
  best: RayHit | null,
): RayHit | null {
  // Most of a deep floor is far below a level shot.
  const end = o.y + dir.y * (best ? best.t : max),
    low = Math.min(o.y, end),
    high = Math.max(o.y, end);
  for (let q = start; q < list.length; q++) {
    const b = list[q];
    if (b.max.y < low || b.min.y > high) continue;
    const w = b.turn;
    let lo = b.min,
      hi = b.max,
      from = o,
      way = dir;
    if (w) {
      const at = inTurn(w, o.x, o.z);
      lo = v3(-w.hx, b.min.y, -w.hz);
      hi = v3(w.hx, b.max.y, w.hz);
      from = v3(at.u, o.y, at.w);
      way = v3(dir.x * w.c - dir.z * w.s, dir.y, dir.x * w.s + dir.z * w.c);
    }
    // Written out per axis: this runs more than anything else in the game.
    let t0 = 0,
      t1 = best ? best.t : max,
      axis = -1;
    if (way.x < 1e-9 && way.x > -1e-9) {
      if (from.x < lo.x || from.x > hi.x) continue;
    } else {
      const inv = 1 / way.x,
        a = (lo.x - from.x) * inv,
        z = (hi.x - from.x) * inv,
        n = a < z ? a : z,
        f = a < z ? z : a;
      if (n > t0) {
        t0 = n;
        axis = 0;
      }
      if (f < t1) t1 = f;
      if (t0 > t1) continue;
    }
    if (way.z < 1e-9 && way.z > -1e-9) {
      if (from.z < lo.z || from.z > hi.z) continue;
    } else {
      const inv = 1 / way.z,
        a = (lo.z - from.z) * inv,
        z = (hi.z - from.z) * inv,
        n = a < z ? a : z,
        f = a < z ? z : a;
      if (n > t0) {
        t0 = n;
        axis = 2;
      }
      if (f < t1) t1 = f;
      if (t0 > t1) continue;
    }
    if (way.y < 1e-9 && way.y > -1e-9) {
      if (from.y < lo.y || from.y > hi.y) continue;
    } else {
      const inv = 1 / way.y,
        a = (lo.y - from.y) * inv,
        z = (hi.y - from.y) * inv,
        n = a < z ? a : z,
        f = a < z ? z : a;
      if (n > t0) {
        t0 = n;
        axis = 1;
      }
      if (f < t1) t1 = f;
      if (t0 > t1) continue;
    }
    if (t0 > t1 || axis < 0) continue;
    let normal = v3();
    const k = axis === 0 ? 'x' : axis === 1 ? 'y' : 'z';
    normal[k] = -Math.sign(way[k]);
    if (w) normal = v3(normal.x * w.c + normal.z * w.s, normal.y, normal.z * w.c - normal.x * w.s);
    best = { t: t0, box: b, normal };
  }
  return best;
}
