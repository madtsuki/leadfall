import { type Arena, type Box, isFree, liveBoxes, mk, raycast, type Spawn, type Turn, turned } from './arena';
import { MAP, ZONE } from './config';
import { clamp, dirFrom, len, norm, rng, sub, type V3, v3 } from './math';

/**
 * Maps are built from tiles, mirrored by rotation, then the best of several candidates is kept.
 *
 * - Size follows the lobby: every player gets the same floor area, so fights come as often at 4 as at 10.
 * - Teams get a map that is the same turned 180 degrees, free-for-all and three or four teams one that is the same turned 90, so no start is better.
 * - Built-up tiles are rationed by floor area; the rest are clearings, so bigger lobbies don't mean more clutter.
 * - Open lanes ring every tile. A lane can be walled off only while each junction keeps three ways out, so there
 *   are always loops and never dead ends.
 * - Candidates are scored on open floor, sightlines, variety and reach (`measure`), against the hand-made arena.
 */

type Part = [
  kind: 'block' | 'platform' | 'stair',
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  /** Degrees off square to the map. */
  askew?: number,
];
interface Module {
  id: string;
  parts: Part[];
  /** The same idea with its walls on the diagonal. Half of them are built this way. */
  askew?: Part[];
  scrap?: V3;
  /** Has a 2.4 m deck a bridge can meet on its left and right. */
  deck?: boolean;
}

const steps = (z: number, d: number): Part[] =>
  Array.from({ length: 7 }, (_, i): Part => ['stair', -1.85 + i * 0.5, 0, z, 0.5, 0.3 * (i + 1), d]);

const MODULES: Module[] = [
  {
    id: 'hill',
    deck: true,
    scrap: v3(0, 2.4, -1.2),
    parts: [
      ['platform', 0, 0, -1.3, 6.4, 2.4, 3.8],
      ...steps(1.5, 1.8),
      ['platform', 2.3, 0, 1.5, 1.8, 2.4, 1.8],
      ['block', 0, 2.4, -3, 3, 1.2, 0.4],
    ],
  },
  {
    id: 'tunnel',
    deck: true,
    scrap: v3(0, 0, 0),
    parts: [
      ['block', -2.5, 0, 0, 0.6, 2.1, 5.8],
      ['block', 2.5, 0, 0, 0.6, 2.1, 5.8],
      ['platform', 0, 2.1, 0, 5.6, 0.3, 5.8],
      ['block', 0, 2.4, -2.7, 2.6, 1.2, 0.4],
    ],
  },
  {
    id: 'walls',
    parts: [
      ['block', -1.9, 0, -0.8, 0.9, 3.2, 4.6],
      ['block', 1.9, 0, 0.8, 0.9, 3.2, 4.6],
      ['block', 0.4, 0, -2.6, 1.6, 1.2, 0.8],
    ],
    askew: [
      ['block', -1.2, 0, -1.2, 4.6, 3.2, 0.9, 45],
      ['block', 1.2, 0, 1.2, 4.6, 3.2, 0.9, 45],
    ],
  },
  {
    id: 'crates',
    parts: [
      ['block', -1.5, 0, 1.5, 2.4, 2.2, 2.4],
      ['block', 0.65, 0, 1.6, 1.9, 1.2, 1.9],
      ['block', 1.7, 0, -1.7, 3, 1.2, 1],
      ['block', -2.2, 0, -1.8, 1, 1.2, 2.2],
    ],
  },
  {
    id: 'pillars',
    scrap: v3(0, 0, -1.4),
    parts: [
      ['block', -2, 0, -2, 1.2, 3.4, 1.2],
      ['block', 2, 0, -2, 1.2, 3.4, 1.2],
      ['block', -2, 0, 2, 1.2, 3.4, 1.2],
      ['block', 2, 0, 2, 1.2, 3.4, 1.2],
      ['block', 0, 0, 0.3, 1.8, 1.2, 1],
    ],
    askew: [
      ['block', -2, 0, -2, 1.2, 3.4, 1.2, 45],
      ['block', 2, 0, -2, 1.2, 3.4, 1.2, 45],
      ['block', -2, 0, 2, 1.2, 3.4, 1.2, 45],
      ['block', 2, 0, 2, 1.2, 3.4, 1.2, 45],
      ['block', 0, 0, 0, 1.2, 1.2, 1, 45],
    ],
  },
  {
    id: 'corner',
    scrap: v3(0.4, 0, 0.6),
    parts: [
      ['block', -2.4, 0, 0, 0.8, 3.2, 5.6],
      ['block', 0.5, 0, 2.4, 5, 3.2, 0.8],
      ['block', 1.7, 0, -1.6, 2, 1.2, 1],
    ],
    // An arrowhead: two walls meeting in a point, open behind. Set back, so a wall in the lane can't close it.
    askew: [
      ['block', -1.45, 0, 0.2, 4.6, 3.2, 0.8, 45],
      ['block', 1.45, 0, 0.2, 4.6, 3.2, 0.8, -45],
      ['block', 2.4, 0, -2.4, 1.4, 1.2, 0.8, -45],
    ],
  },
  {
    id: 'yard',
    scrap: v3(0, 0, 0),
    parts: [
      ['block', -1.4, 0, -2.4, 3, 1.2, 0.7],
      ['block', 2.4, 0, -1.2, 0.7, 1.2, 3],
      ['block', 1.4, 0, 2.4, 3, 1.2, 0.7],
      ['block', -2.4, 0, 1.2, 0.7, 3.2, 3],
    ],
  },
];

/** Open ground: one thing to duck behind, or nothing. These set how roomy a map feels. */
const CLEARINGS: Module[] = [
  { id: 'bare', scrap: v3(0, 0, 0), parts: [] },
  {
    id: 'crate',
    scrap: v3(1.8, 0, 0),
    parts: [['block', 0, 0, 0, 1.8, 1.2, 1.8]],
    askew: [['block', 0, 0, 0, 1.8, 1.2, 1.8, 45]],
  },
  {
    id: 'low',
    scrap: v3(0, 0, 1.4),
    parts: [['block', 0, 0, 0, 3.6, 1.2, 0.7]],
    askew: [['block', 0, 0, 0, 3.6, 1.2, 0.7, 45]],
  },
];

/** The landmark: a deck with stairs on all four sides and a mast you can see from anywhere. */
const centre = (): Box[] => {
  const out: Box[] = [mk('platform', 0, 0, 0, 5, 2.4, 5), mk('block', 0, 2.4, 0, 1.2, 5.5, 1.2)];
  const side: Part[] = [
    ...steps(3.1, 1.2).map((p): Part => [p[0], p[1] - 0.4, p[2], p[3], p[4], p[5], p[6]]),
    ['platform', 1.75, 0, 3.1, 1.5, 2.4, 1.2],
  ];
  for (let q = 0; q < 4; q++) out.push(...side.map(p => place(p, 0, 0, q)));
  return out;
};

/** Quarter turn about the origin. */
const turn = (x: number, z: number, q: number): [number, number] =>
  [
    [x, z],
    [-z, x],
    [-x, -z],
    [z, -x],
  ][q & 3] as [number, number];

function place(p: Part, cx: number, cz: number, q: number): Box {
  const [x, z] = turn(p[1], p[3], q),
    odd = q & 1;
  if (p[7])
    return turned(cx + x, p[2], cz + z, p[4] / 2, p[5], p[6] / 2, ((p[7] - q * 90) * Math.PI) / 180, p[0]);
  return mk(p[0], cx + x, p[2], cz + z, odd ? p[6] : p[4], p[5], odd ? p[4] : p[6]);
}
/** Its long side points along (c, -s), which turns like any other place. */
function spun(t: Turn, q: number): Turn {
  const [x, z] = turn(t.x, t.z, q),
    [c, s] = turn(t.c, -t.s, q);
  return { ...t, x, z, c, s: -s };
}
const turnBox = (b: Box, q: number): Box => {
  const [x0, z0] = turn(b.min.x, b.min.z, q),
    [x1, z1] = turn(b.max.x, b.max.z, q);
  return {
    kind: b.kind,
    min: v3(Math.min(x0, x1), b.min.y, Math.min(z0, z1)),
    max: v3(Math.max(x0, x1), b.max.y, Math.max(z0, z1)),
    ...(b.turn && { turn: spun(b.turn, q) }),
  };
};

export interface MapOptions {
  players: number;
  /** 2, 3 or 4 teams. 0 is everyone for themselves. */
  teams: number;
}

/** Tile count and width for a lobby. */
export function sizeFor(players: number) {
  const side = Math.sqrt(MAP.areaPerPlayer * players) - MAP.edge * 2;
  const n = Math.max(3, Math.round((side / MAP.tile - 1) / 2) * 2 + 1);
  return { n, tile: Math.max(MAP.tileMin, side / n) };
}

type Draft = Arena & { used: string[]; g: number; tile: number };
function candidate(seed: number, o: MapOptions): Draft {
  const rand = rng(seed),
    { n, tile } = sizeFor(o.players),
    g = (n - 1) / 2,
    half = (n * tile) / 2 + MAP.edge,
    order = o.teams === 2 ? 2 : 4,
    quarter = 4 / order,
    cover = MAP.laneCover + MAP.laneCoverMore * Math.max(0, o.players - 6);
  const own = (i: number, j: number) => (order === 4 ? i >= 1 && j >= 0 : j > 0 || (j === 0 && i > 0));

  // Deal modules from a shuffled hand, so a map never leans on one shape.
  const hand: Module[] = [];
  const deal = () => {
    if (!hand.length) for (const m of MODULES) hand.splice(Math.floor(rand() * (hand.length + 1)), 0, m);
    return hand.pop()!;
  };
  // Only so many built-up tiles for the floor area. The rest are clearings, spread evenly rather than bunched.
  const tiles = (n * n - 1) / order,
    built = clamp(Math.round((half * 2) ** 2 / MAP.areaPerModule / order), 1, tiles);
  let share = rand();
  const cells = new Map<string, { m: Module; q: number }>();
  const part: Box[] = [],
    scrap: V3[] = [],
    used: string[] = [];
  for (let j = -g; j <= g; j++)
    for (let i = -g; i <= g; i++) {
      if (!own(i, j)) continue;
      share += built / tiles;
      const full = share >= 1;
      if (full) share -= 1;
      const m = full ? deal() : CLEARINGS[Math.floor(rand() * CLEARINGS.length)],
        q = Math.floor(rand() * 4),
        parts = m.askew && rand() < MAP.askew ? m.askew : m.parts;
      if (full) used.push(m.id);
      for (let r = 0; r < order; r++) {
        const [x, z] = turn(i, j, r * quarter);
        cells.set(`${x},${z}`, { m, q: (q + r * quarter) & 3 });
      }
      part.push(...parts.map(p => place(p, i * tile, j * tile, q)));
      if (m.scrap) {
        const [x, z] = turn(m.scrap.x, m.scrap.z, q);
        scrap.push(v3(i * tile + x, m.scrap.y, j * tile + z));
      }
    }

  // Lanes: bridge neighbouring decks, wall some of the rest to cut long sightlines.
  const lost = new Map<string, number>();
  const seen = new Set<string>();
  const lanes: { x: number; z: number; alongX: boolean; key: string }[] = [];
  for (let j = -g; j <= g; j++)
    for (let i = -g; i <= g; i++) {
      if (i < g) lanes.push({ x: i + 0.5, z: j, alongX: true, key: '' });
      if (j < g) lanes.push({ x: i, z: j + 0.5, alongX: false, key: '' });
    }
  for (let k = lanes.length - 1; k > 0; k--) {
    const r = Math.floor(rand() * (k + 1));
    [lanes[k], lanes[r]] = [lanes[r], lanes[k]];
  }
  const all: Box[] = [];
  for (const l of lanes) {
    if (seen.has(`${l.x},${l.z}`)) continue;
    const orbit = Array.from({ length: order }, (_, r) => turn(l.x, l.z, r * quarter));
    orbit.forEach(([x, z]) => seen.add(`${x},${z}`));
    const a = cells.get(l.alongX ? `${l.x - 0.5},${l.z}` : `${l.x},${l.z - 0.5}`),
      b = cells.get(l.alongX ? `${l.x + 0.5},${l.z}` : `${l.x},${l.z + 0.5}`);
    const meets = (c?: { m: Module; q: number }) => !!c?.m.deck && (c.q & 1) === (l.alongX ? 0 : 1);
    let box: Box | null = null;
    if (meets(a) && meets(b)) {
      const len = tile - 5;
      box = mk('platform', l.x * tile, 2.1, l.z * tile, l.alongX ? len : 1.8, 0.3, l.alongX ? 1.8 : len);
    } else if (a && b && rand() < cover) {
      // The junctions at the two ends of this stretch of lane, in every rotated copy.
      const ends = orbit.flatMap(([x, z], r) => {
        const across = l.alongX !== !!((r * quarter) & 1);
        return across ? [`${x},${z - 0.5}`, `${x},${z + 0.5}`] : [`${x - 0.5},${z}`, `${x + 0.5},${z}`];
      });
      const tall =
        rand() < 0.6 && ends.every(e => (lost.get(e) ?? 0) + ends.filter(x => x === e).length <= 1);
      if (tall) for (const e of ends) lost.set(e, (lost.get(e) ?? 0) + 1);
      const w = tall ? tile - 4.6 : 2.2,
        slip = (rand() - 0.5) * 1.6;
      box = l.alongX
        ? mk('block', l.x * tile, 0, l.z * tile + slip, w, tall ? 3.2 : 1.2, 0.8)
        : mk('block', l.x * tile + slip, 0, l.z * tile, 0.8, tall ? 3.2 : 1.2, w);
      // Only low cover: a tall wall has to close its lane from side to side.
      if (!tall && rand() < MAP.askew) {
        const [x, z] = l.alongX ? [l.x * tile, l.z * tile + slip] : [l.x * tile + slip, l.z * tile];
        box = place(['block', 0, 0, 0, w, 1.2, 0.8, 45], x, z, Math.floor(rand() * 2));
      }
    }
    if (box) for (let r = 0; r < order; r++) all.push(turnBox(box, r * quarter));
  }
  for (let r = 0; r < order; r++) all.push(...part.map(b => turnBox(b, r * quarter)));

  const side = half * 2,
    boxes: Box[] = [
      mk('floor', 0, -1, 0, side, 1, side),
      mk('bound', 0, 0, half + 0.5, side + 2, 6, 1),
      mk('bound', 0, 0, -half - 0.5, side + 2, 6, 1),
      mk('bound', half + 0.5, 0, 0, 1, 6, side),
      mk('bound', -half - 0.5, 0, 0, 1, 6, side),
      ...centre(),
      ...all,
    ];

  // Lead is shared out like floor: a set amount per player, in whole rotations so nobody starts nearer to more.
  scrap.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  const keep = Math.max(1, Math.round((o.players * MAP.scrapPerPlayer - 4) / order));
  const every = Math.max(1, scrap.length / keep);
  const piles: V3[] = [0, 1, 2, 3].map(q => v3(...(([x, z]) => [x, 2.4, z] as const)(turn(0, 1.6, q))));
  for (let k = 0; k < Math.min(keep, scrap.length); k++) {
    const s = scrap[Math.floor(k * every)];
    for (let r = 0; r < order; r++) {
      const [x, z] = turn(s.x, s.z, r * quarter);
      piles.push(v3(x, s.y, z));
    }
  }
  const arena = { half, boxes, spawns: [] as Spawn[], scrap: piles, centre: v3(0, 2.4, 1.6), used, g, tile };
  liveBoxes(arena); // files the boxes, which speeds up everything below
  arena.spawns = o.teams ? teamSpawns(half, o.teams, o.players / o.teams) : openSpawns(arena, g, tile);
  return arena;
}

/**
 * Teams line up in the lane just inside the outer wall. Two face each other and four take a side each. Three stand at the
 * corners of an equal triangle, so every pair starts equally far apart.
 */
function teamSpawns(half: number, teams: number, size: number): Spawn[] {
  const r = half - 1.2,
    side = -(Math.sqrt(3) - 1) * r; // how far along its wall the second and third team stand
  // Middle of the line, and whether it runs along x or z.
  const lines: [number, number, 'x' | 'z'][] =
    teams === 3
      ? [
          [0, r, 'x'],
          [-r, side, 'z'],
          [r, side, 'z'],
        ]
      : (
          [
            [0, r, 'x'],
            [0, -r, 'x'],
            [r, 0, 'z'],
            [-r, 0, 'z'],
          ] as [number, number, 'x' | 'z'][]
        ).slice(0, teams);
  return lines.flatMap(([x, z, along], team) =>
    Array.from({ length: size }, (_, k): Spawn => {
      const d = (k - (size - 1) / 2) * 2.6,
        pos = along === 'x' ? v3(x + d, 0, z) : v3(x, 0, z + d);
      return { team, pos, yaw: Math.atan2(x, z) };
    }),
  );
}

/** Every lane junction is a possible start, looking down its longest view that isn't the outer wall. */
function openSpawns(a: Arena, g: number, tile: number): Spawn[] {
  const out: Spawn[] = [];
  for (let j = -g - 0.5; j <= g + 0.5; j++)
    for (let i = -g - 0.5; i <= g + 0.5; i++) {
      const pos = v3(i * tile, 0, j * tile);
      if (!isFree(a.boxes, pos.x, 0.01, pos.z, 0.45, 1.8)) continue;
      let yaw = 0,
        best = -1;
      for (let k = 0; k < 16; k++) {
        const y = (k / 16) * Math.PI * 2,
          d = dirFrom(y, 0),
          inward = -(d.x * pos.x + d.z * pos.z) / (Math.hypot(pos.x, pos.z) || 1);
        if (inward < 0.2) continue;
        const t = raycast(a.boxes, v3(pos.x, 1.5, pos.z), d, 40)?.t ?? 40;
        if (t > best) {
          best = t;
          yaw = y;
        }
      }
      out.push({ team: -1, pos, yaw });
    }
  return out;
}

/**
 * Where a rotating point stops: the landmark first, then roomy spots around it. Each comes with its turned copies, so over
 * a full round no team has had the shorter walk. Opposite copies follow each other, which keeps the fight moving.
 */
function zones(a: Arena, teams: number): V3[] {
  const quarters = teams === 2 ? [0, 2] : [0, 2, 1, 3],
    out = [v3(0, 0, 0)],
    far = (x: number, z: number) => Math.min(...out.map(p => Math.hypot(p.x - x, p.z - z)));
  while (out.length < 5) {
    let best: [number, number] | null = null,
      top = -Infinity;
    for (let x = 0; x < a.half - ZONE.radius - 1; x++)
      for (let z = 1 - Math.floor(a.half); z < a.half - ZONE.radius - 1; z++) {
        if (z < ZONE.radius + 1 - a.half) continue;
        const gap = Math.min(far(x, z), Math.hypot(x, z) * (quarters.length === 4 ? Math.SQRT2 : 2));
        if (gap < ZONE.radius * 2 + 1 || !isFree(a.boxes, x, 0.01, z, 0.45, 1.8)) continue;
        let room = 0;
        for (let k = 0; k < 24; k++) {
          const r = ZONE.radius * (k % 3 ? 0.85 : 0.45),
            t = (k / 24) * Math.PI * 2;
          room += +isFree(a.boxes, x + Math.cos(t) * r, 0.01, z + Math.sin(t) * r, 0.35, 1.8);
        }
        const starts = Math.min(...a.spawns.map(s => Math.hypot(s.pos.x - x, s.pos.z - z)));
        const score = room / 24 + Math.min(gap, a.half) / a.half - Math.max(0, 11 - starts) * 0.15;
        if (score > top) {
          top = score;
          best = [x, z];
        }
      }
    if (!best) break;
    const [x, z] = best;
    out.push(...quarters.map(q => v3(...(([i, j]) => [i, 0, j] as const)(turn(x, z, q)))));
  }
  return out;
}

export interface Measure {
  open: number; // share of the floor you can stand on
  reach: number; // share of that floor you can walk to from the first spawn
  sight: number; // average view distance at eye height, metres
  long: number; // share of views longer than 30 m
}

/** What a map plays like, from geometry alone. */
export function measure(a: Arena): Measure {
  const n = Math.floor(a.half * 2),
    at = (k: number) => -a.half + ((k + 0.5) * a.half * 2) / n,
    free = new Uint8Array(n * n),
    // What can be shot out doesn't cut a place off.
    fixed = a.boxes.some(b => b.plug) ? a.boxes.filter(b => !b.plug) : a.boxes;
  let open = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      if (isFree(fixed, at(i), 0.05, at(j), 0.3, 1.7)) {
        free[j * n + i] = 1;
        open++;
      }
  const cell = (v: number) => clamp(Math.floor(((v + a.half) / (a.half * 2)) * n), 0, n - 1);
  const s = a.spawns[0].pos,
    todo = [cell(s.z) * n + cell(s.x)],
    seen = new Uint8Array(n * n);
  let reached = 0;
  while (todo.length) {
    const c = todo.pop()!;
    if (seen[c] || !free[c]) continue;
    seen[c] = 1;
    reached++;
    const i = c % n;
    if (i > 0) todo.push(c - 1);
    if (i < n - 1) todo.push(c + 1);
    if (c >= n) todo.push(c - n);
    if (c < n * (n - 1)) todo.push(c + n);
  }
  let sum = 0,
    long = 0,
    rays = 0,
    k = 0;
  const every = Math.max(1, Math.floor(open / 70));
  for (let c = 0; c < n * n; c++) {
    if (!free[c] || k++ % every) continue;
    for (let r = 0; r < 12; r++) {
      const t = raycast(
        a.boxes,
        v3(at(c % n), 1.5, at(Math.floor(c / n))),
        dirFrom((r / 12) * Math.PI * 2 + c, 0),
        90,
      );
      const d = t ? t.t : 90;
      sum += d;
      rays++;
      if (d > 30) long++;
    }
  }
  return { open: open / (n * n), reach: reached / Math.max(1, open), sight: sum / rays, long: long / rays };
}

/** Pairs of opposing starts that can see each other before anyone has moved. */
function exposed(a: Arena) {
  let n = 0;
  for (const s of a.spawns)
    for (const q of a.spawns) {
      if (q.team <= s.team) continue;
      const from = v3(s.pos.x, 1.6, s.pos.z),
        to = sub(v3(q.pos.x, 1.6, q.pos.z), from);
      if (!raycast(a.boxes, from, norm(to), len(to))) n++;
    }
  return n;
}

/** Lower is better. */
function flaws(a: Arena & { used: string[] }, m: Measure) {
  const kinds = new Set(a.used).size / Math.min(MODULES.length, a.used.length);
  const decks = a.used.filter(u => u === 'hill' || u === 'tunnel').length / a.used.length;
  return (
    exposed(a) * 10 +
    (1 - m.reach) * 50 +
    Math.abs(m.open - MAP.open) * 6 +
    Math.abs(m.sight - MAP.sight) / 5 +
    m.long * 12 +
    // Big maps drift towards sniper alleys: past this share, almost any other candidate is better.
    Math.max(0, m.long - MAP.longMost) * 150 +
    (1 - kinds) * 1.5 +
    Math.abs(decks - 0.3) * 2
  );
}

/** One candidate per step, yielding how far along it is, so a menu can keep drawing. */
export function* generateSteps(seed: number, o: MapOptions): Generator<number, Arena> {
  let best: Draft | null = null,
    low = Infinity;
  const tries = MAP.candidates + MAP.candidatesMore * Math.max(0, o.players - 10);
  for (let k = 0; k < tries; k++) {
    const a = candidate(seed * 31 + k * 7919, o),
      f = flaws(a, measure(a));
    if (f < low) {
      low = f;
      best = a;
    }
    yield (k + 1) / tries;
  }
  if (o.teams) {
    best!.open = openSpawns(best!, best!.g, best!.tile);
    best!.points = zones(best!, o.teams);
  }
  return best!;
}
export function generate(seed: number, o: MapOptions): Arena {
  const job = generateSteps(seed, o);
  for (;;) {
    const s = job.next();
    if (s.done) return s.value;
  }
}
