import { type Arena, type Box, FOUNDRY, mk, raycast, type Spawn, tileId } from './arena';
import { TILE } from './config';
import { dirFrom, type V3, v3 } from './math';

/**
 * Maps made by hand, each for one kind of match and lobby size. They are drawn as one piece that is then turned: two
 * copies for two sides, four for everyone for themselves or four teams, so no start is better than another.
 * Heights: 1.2 covers you crouched, 2.4 can be climbed, 3.2 can't.
 */
class Sketch {
  boxes: Box[] = [];
  constructor(
    readonly half: number,
    readonly copies: 2 | 4,
  ) {
    const w = half * 2;
    this.boxes.push(
      mk('floor', 0, -1, 0, w, 1, w),
      mk('bound', 0, 0, half + 0.5, w + 2, 6, 1),
      mk('bound', 0, 0, -half - 0.5, w + 2, 6, 1),
      mk('bound', half + 0.5, 0, 0, 1, 6, w),
      mk('bound', -half - 0.5, 0, 0, 1, 6, w),
    );
  }
  /** Something in the very middle, which is its own copy. */
  middle(...list: Box[]) {
    this.boxes.push(...list);
    return this;
  }
  add(...list: (Box | Box[])[]) {
    for (const b of list.flat())
      for (let k = 0; k < this.copies; k++) {
        const [ax, az] = this.turn(b.min.x, b.min.z, k),
          [bx, bz] = this.turn(b.max.x, b.max.z, k);
        this.boxes.push({
          kind: b.kind,
          min: v3(Math.min(ax, bx), b.min.y, Math.min(az, bz)),
          max: v3(Math.max(ax, bx), b.max.y, Math.max(az, bz)),
        });
      }
    return this;
  }
  private turn(x: number, z: number, k: number): [number, number] {
    if (this.copies === 2) return k ? [-x, -z] : [x, z];
    for (; k > 0; k--) [x, z] = [-z, x];
    return [x, z];
  }
  /** Places and all their copies. Copies come one after another, so a moving point is never nearer one side for long. */
  spots(list: number[][]): V3[] {
    return list.flatMap(([x, z, y = 0]) =>
      (x || z ? Array.from({ length: this.copies }, (_, k) => k) : [0]).map(k => {
        const [a, b] = this.turn(x, z, k);
        return v3(a + 0, y, b + 0);
      }),
    );
  }
  /** Starts facing the middle. With `teams`, each copy belongs to the next team. */
  starts(list: number[][], teams = false): Spawn[] {
    return this.spots(list).map((pos, i) => ({
      pos,
      yaw: Math.atan2(pos.x, pos.z),
      team: teams ? i % this.copies : -1,
    }));
  }
}
const low = (x: number, z: number, w: number, d: number, y = 0) => mk('block', x, y, z, w, 1.2, d),
  tall = (x: number, z: number, w: number, d: number) => mk('block', x, 0, z, w, 3.2, d),
  deck = (x: number, z: number, w: number, d: number) => mk('platform', x, 0, z, w, 2.4, d),
  /** A deck you can run under. */
  bridge = (x: number, z: number, w: number, d: number) => mk('platform', x, 2.1, z, w, 0.3, d),
  /** Down from a deck: starts at its edge and goes the way of (dx, dz). */
  stairs = (x: number, z: number, dx: number, dz: number, wide = 3) =>
    Array.from({ length: 7 }, (_, i) => {
      const out = 0.25 + i * 0.5;
      return mk('stair', x + dx * out, 0, z + dz * out, dx ? 0.5 : wide, 2.1 - i * 0.3, dz ? 0.5 : wide);
    });

/** Duel: tight, with no high ground in the middle. A ledge on each side, and each side has the quicker way up one. */
function anvil(): Arena {
  const s = new Sketch(20, 2)
    .middle(tall(0, 0, 2.4, 2.4))
    .add(
      tall(0, 12.5, 7, 1),
      deck(-16.5, 1, 7, 10),
      stairs(-17.5, 6, 0, 1),
      low(-13.2, 3.4, 0.4, 3, 2.4),
      low(-4.6, 3.6, 3.4, 0.8),
      tall(-7.5, 9, 1, 4.5),
      tall(7.6, 4.4, 3.4, 1),
      low(7, 10.5, 2, 2),
      low(14.5, 13, 2.4, 2.4),
      low(-11.5, 15.5, 1, 2.6),
    );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts([[0, 17]], true),
    scrap: s.spots([
      [0, 3.4],
      [-16.5, -1.5, 2.4],
      [11, 9.5],
      [-10, 11.5],
    ]),
    centre: v3(0, 0, 3.4),
  };
}

/** Free-for-all, 4 to 6: a raised middle everyone can reach and nobody can sit on, and a lookout in each corner. */
function crucible(): Arena {
  const s = new Sketch(26, 4)
    .middle(deck(0, 0, 9, 9), mk('block', 0, 2.4, 0, 1.6, 3.2, 1.6))
    .add(
      stairs(2.6, 4.5, 0, 1),
      low(-2, 4.3, 3.4, 0.4, 2.4),
      tall(-1.5, 12.5, 6, 1),
      low(7.5, 9.5, 3, 1),
      low(-8.5, 12, 2, 2),
      deck(20.5, 20.5, 7, 7),
      stairs(17, 21.5, -1, 0),
      low(21.5, 17.2, 3, 0.4, 2.4),
      tall(11.5, 16.5, 1, 5),
      tall(-5, 20.5, 1, 4.5),
      low(4, 18.5, 3.4, 1),
    );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts([
      [-15.5, 22.5],
      [15.5, 17.5],
      [15.5, 24.5],
      [-3.5, 22.5],
      [8.5, 20.5],
      [-9.5, 17.5],
      [-1.5, 14.5],
    ]),
    scrap: s.spots([
      [3, -3, 2.4],
      [21, 21, 2.4],
      [0, 15.5],
    ]),
    centre: v3(0, 2.4, 2),
  };
}

/** Free-for-all, 8 to 10: four halls around an open hub, with yards in the corners. */
function smelter(): Arena {
  const s = new Sketch(36, 4).middle(low(0, 0, 2.4, 2.4)).add(
    // hub
    tall(5.5, 4, 1, 5),
    low(-4.5, 8, 3, 1),
    // a hall: climb it from one end, take the stairs at the other
    deck(0, 18, 12, 6),
    stairs(6, 18.5, 1, 0),
    low(-3, 15.2, 4, 0.4, 2.4),
    mk('block', 1.5, 2.4, 19, 1.2, 2.4, 1.2),
    // between halls
    tall(13, 9.5, 5, 1),
    low(10, 13.5, 1, 3),
    tall(16.5, 15, 1, 5),
    low(19.5, 11.5, 2, 2),
    // yard
    deck(29, 30, 7, 6),
    stairs(25.5, 30.5, -1, 0),
    low(30, 27.2, 3, 0.4, 2.4),
    tall(22, 24, 6, 1),
    tall(25.5, 18.5, 1, 4),
    low(31, 20.5, 2.4, 2.4),
    // behind the hall
    tall(-6, 27, 1, 6),
    low(4, 27, 3.4, 1),
    low(12, 29, 2.2, 2.2),
    tall(-14, 30.5, 1, 5),
  );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts([
      [33, 15],
      [-31.5, 33.5],
      [-19.5, 27.5],
      [-12.5, 30.5],
      [-3.5, 27.5],
      [23.5, 25.5],
      [-9.5, 24.5],
      [9, 33],
    ]),
    scrap: s.spots([
      [3, 2.5],
      [-3.5, 18, 2.4],
      [9, 24],
      [29, 29.5, 2.4],
      [20, 19],
      [0, 29.5],
    ]),
    centre: v3(0, 1.2, 0),
  };
}

/** Two teams of 2 or 3: a bridge over the middle, run under it or fight for the top, and a yard on either side. */
function causeway(): Arena {
  const s = new Sketch(27, 2)
    .middle(bridge(0, 0, 10, 3))
    .add(
      deck(-8.5, 0, 7, 6),
      stairs(-9, 3, 0, 1),
      low(-6.6, 2.8, 3, 0.4, 2.4),
      tall(1.5, 18.5, 11, 1),
      low(-9.5, 19, 3, 1),
      low(1, 7, 4, 0.9),
      tall(7.5, 11, 4.5, 1),
      low(-3.5, 12.5, 2, 2),
      tall(-14, 9, 1, 6),
      low(-20, 11.5, 4, 1),
      tall(-16, -4, 4, 1),
      low(-22.5, 2, 2, 2.6),
      tall(15.5, 16, 1, 5),
      low(20, 19, 2.4, 2.4),
      low(12.5, 4.5, 1, 3),
    );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts(
      [
        [2, 23],
        [-1.5, 23],
        [5.5, 23],
        [-4.5, 24.5],
        [9, 23.5],
      ],
      true,
    ),
    open: s.starts([
      [0, 23],
      [9.5, 24.5],
      [17.5, 16.5],
      [-8, 23.5],
      [-22.5, 7.5],
      [16.5, 7.5],
      [-15.5, 7.5],
      [22, 23.5],
    ]),
    points: s.spots([
      [0, 0],
      [-18.5, 5.5],
      [-2, 15.5],
    ]),
    scrap: s.spots([
      [0, 0, 2.4],
      [0, 3.8],
      [-8.5, -1.5, 2.4],
      [-19, 7],
      [9, 14],
      [-10, 14.5],
      [20, 8],
    ]),
    centre: v3(0, 0, 0),
  };
}

/** Two teams of 4 or 5: rows of wagons make lanes, flat ones to climb and high ones to go around. */
function railyard(): Arena {
  const s = new Sketch(36, 2).middle(deck(0, 0, 8, 4)).add(
    stairs(-2, 2, 0, 1),
    low(2.2, 1.8, 3.4, 0.4, 2.4),
    // the near row
    tall(-3, 11, 9, 2.6),
    deck(9.5, 11, 9, 3),
    stairs(14, 11, 1, 0),
    low(9, 9.7, 3, 0.4, 2.4),
    deck(-16.5, 11, 9, 3),
    stairs(-21, 11, -1, 0),
    tall(25, 9.5, 6, 2.6),
    // the far lane
    tall(11.5, 0.5, 2.6, 7),
    low(-7.5, 4.5, 1, 3),
    low(17.5, 4.5, 3, 1),
    tall(-20.5, 2.5, 2.6, 7),
    low(-27, 6, 2.4, 2.4),
    low(28.5, 2, 1, 4),
    low(-13, 5.5, 2.2, 2.2),
    // the yard in front of the start
    low(3, 17, 4, 1),
    low(-9.5, 17.5, 2.2, 2.2),
    tall(0, 24, 12, 1),
    tall(-14, 21.5, 1, 5),
    tall(15, 21, 1, 6),
    low(21.5, 17.5, 2.4, 2.4),
    low(-22.5, 18.5, 4, 1),
    tall(-29, 15.5, 5, 1),
    low(22.5, 27, 1, 3),
    low(-22, 28, 2.2, 2.2),
    low(30.5, 21, 3, 1),
  );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts(
      [
        [0, 30],
        [-4, 30],
        [4, 30],
        [-8, 30.5],
        [8, 30.5],
      ],
      true,
    ),
    open: s.starts([
      [0, 30],
      [-15.5, 21.5],
      [3.5, 22.5],
      [16.5, 19.5],
      [-3.5, 22.5],
      [-29.5, 17.5],
      [24.5, 6.5],
      [-20.5, 7.5],
      [30, 30],
      [9, 31],
    ]),
    points: s.spots([
      [0, 6],
      [24, 14.5],
      [-15, 15.8],
    ]),
    scrap: s.spots([
      [-2, 0, 2.4],
      [4, 7],
      [9.5, 11.5, 2.4],
      [-16.5, 11, 2.4],
      [24, 5],
      [-25, 10],
      [0, 20.5],
      [20, 23],
      [-18.5, 24],
      [-8, 0.5],
      [-29, 1],
      [30, 25.5],
    ]),
    centre: v3(0, 2.4, 1),
  };
}

/** Three or four teams of 2 or 3: a walled start on each side, a way between every two, and a stepped middle. */
function quarry(): Arena {
  const s = new Sketch(33, 4)
    .middle(deck(0, 0, 7, 7), low(0, 0, 2.4, 2.4, 2.4))
    .add(
      stairs(1.8, 3.5, 0, 1),
      low(-1.9, 3.3, 2.6, 0.4, 2.4),
      low(-4.5, 10, 3, 1),
      tall(3, 14, 7, 1),
      tall(10.5, 8.5, 1, 4.5),
      deck(17, 17, 7, 7),
      stairs(13.5, 18, -1, 0),
      low(18, 13.7, 3, 0.4, 2.4),
      tall(-1, 23.5, 11, 1),
      low(-9.5, 20, 2.2, 2.2),
      tall(10.5, 24.5, 1, 6),
      low(-13.5, 27.5, 1, 3),
      low(23.5, 24.5, 2.4, 2.4),
      tall(27, 20, 1, 4),
      low(5.5, 19, 1, 2.6),
    );
  return {
    half: s.half,
    boxes: s.boxes,
    spawns: s.starts(
      [
        [0, 28],
        [-3.5, 28],
        [3.5, 28],
        [-7, 28.5],
        [7, 28.5],
      ],
      true,
    ),
    open: s.starts([
      [17.5, 21.5],
      [12.5, 26.5],
      [-20.5, 28.5],
      [2.5, 26.5],
      [-4.5, 25.5],
      [-15.5, 21.5],
      [-8, 29.5],
    ]),
    points: s.spots([
      [0, 0, 2.4],
      [12.5, 12.5],
    ]),
    scrap: s.spots([
      [2.3, -2.3, 2.4],
      [17, 17, 2.4],
      [0, 17],
      [8, 12],
      [20, 25],
      [-12, 23],
    ]),
    centre: v3(0, 2.4, 2),
  };
}

/**
 * After Counter-Strike's breakfloor maps: deep ground you can shoot away, over molten lead. A steel wall cuts it in two,
 * or two walls in four. It is too high to climb and goes a couple of layers down, so the only way across is to tunnel
 * under it. Steel piers go all the way down. Played in rounds, one life each. Everything is counted in blocks from the
 * middle one, and `n` is how many it is across.
 */
const DEPTH = 2,
  TOP = DEPTH + TILE.tall * TILE.layers,
  WALL = { deep: 2, high: 9 };
type Cell = [x: number, z: number];
const turned = ([x, z]: Cell, k: number): Cell => {
  for (; k > 0; k--) [x, z] = [-z + 0, x];
  return [x, z];
};
function breakfloor(n: number, cross: boolean, piers: Cell[], crates: Cell[], starts: Cell[][]): Arena {
  const S = TILE.size,
    half = (n * S) / 2,
    w = half * 2,
    high = TOP + WALL.high,
    mid = (n - 1) / 2,
    all = (list: Cell[]) =>
      new Set(list.flatMap(c => (cross ? [0, 1, 2, 3] : [0, 2]).map(k => turned(c, k).join()))),
    steel = all(piers),
    stacked = all(crates),
    boxes = [
      mk('melt', 0, -1, 0, w, 1, w),
      mk('bound', 0, 0, half + 0.5, w + 2, high, 1),
      mk('bound', 0, 0, -half - 0.5, w + 2, high, 1),
      mk('bound', half + 0.5, 0, 0, 1, high, w),
      mk('bound', -half - 0.5, 0, 0, 1, high, w),
    ],
    tiles: Box[] = [],
    lay = (x: number, y: number, z: number, h: number, on?: number) => {
      const b = { ...mk('tile', x * S, y, z * S, S, h, S), wallId: tileId(tiles.length), on };
      return tiles.push(b) - 1;
    };
  for (let z = -mid; z <= mid; z++)
    for (let x = -mid; x <= mid; x++) {
      const wall = !z || (cross && !x),
        key = [x, z].join();
      if (!wall && steel.has(key)) {
        boxes.push(mk('block', x * S, 0, z * S, S, TOP + 3.2, S));
        continue;
      }
      const layers = TILE.layers - (wall ? WALL.deep : 0);
      let top = 0;
      for (let k = 0; k < layers; k++) top = lay(x, DEPTH + k * TILE.tall, z, TILE.tall);
      if (wall) {
        const foot = DEPTH + layers * TILE.tall;
        boxes.push(mk('block', x * S, foot, z * S, S, high - foot, S));
      } else if (stacked.has(key)) lay(x, TOP, z, 1.2, top);
    }
  return {
    half,
    boxes: [...boxes, ...tiles],
    tiles,
    melt: 0.3,
    spawns: starts.flatMap((list, team) =>
      list.map(([x, z]) => ({ pos: v3(x * S, TOP, z * S), yaw: Math.atan2(x, z), team })),
    ),
    scrap: [], // the floor is the lead
    centre: v3(S * 2, TOP, S * 2),
  };
}
const around = (list: Cell[], quarters: number[]) => quarters.map(k => list.map(c => turned(c, k)));
/** Duels and two against two. */
const small = () =>
  breakfloor(
    17,
    false,
    [
      [0, 4],
      [5, 4],
      [-5, 4],
    ],
    [
      [2, 2],
      [-2, 2],
      [7, 6],
      [-7, 6],
    ],
    around(
      [
        [3, 7],
        [-3, 7],
      ],
      [0, 2],
    ),
  );
/** Two bigger teams, either side of one wall. */
const wide = () =>
  breakfloor(
    25,
    false,
    [
      [0, 5],
      [6, 4],
      [-6, 4],
      [10, 7],
      [-10, 7],
    ],
    [
      [3, 3],
      [-3, 3],
      [9, 3],
      [-9, 3],
      [5, 9],
      [-5, 9],
    ],
    around(
      [
        [0, 10],
        [-2, 10],
        [2, 10],
        [-1, 11],
        [1, 11],
      ],
      [0, 2],
    ),
  );
/** Two walls, four parts. Steel keeps the three starts in each part out of sight of one another. */
const quarters = (starts: Cell[][]) =>
  breakfloor(
    25,
    true,
    [
      [5, 5],
      [5, 6],
      [6, 5],
      [6, 9],
      [7, 9],
      [9, 6],
      [9, 7],
    ],
    [
      [3, 3],
      [11, 4],
      [4, 11],
    ],
    starts,
  );
const CORNER: Cell = [10, 10],
  LEFT: Cell = [3, 8],
  RIGHT: Cell = [8, 3];

/** Coming back with your nose against a wall is no start: face the longest view that isn't away from the middle. */
function facing(a: Arena): Arena {
  for (const p of a.open ?? a.spawns) {
    const to = p.yaw;
    let best = -Infinity;
    for (let k = -4; k <= 4; k++) {
      const yaw = to + (k * Math.PI) / 10,
        t = raycast(a.boxes, v3(p.pos.x, p.pos.y + 1.5, p.pos.z), dirFrom(yaw, 0), 20),
        score = (t ? t.t : 20) - Math.abs(k) * 1.5;
      if (score <= best) continue;
      best = score;
      p.yaw = yaw;
    }
  }
  return a;
}

export const MAPS = {
  foundry: FOUNDRY,
  anvil: anvil(),
  crucible: facing(crucible()),
  smelter: facing(smelter()),
  causeway: facing(causeway()),
  railyard: facing(railyard()),
  quarry: facing(quarry()),
  breakfloor: small(),
  breakfloorWide: wide(),
  breakfloorFour: quarters(around([CORNER, [8, 10], [10, 8], [8, 11], [11, 8]], [0, 2, 1, 3])),
  breakfloorAll: quarters([CORNER, LEFT, RIGHT].flatMap(c => [0, 2, 1, 3].map(k => [turned(c, k)]))),
};
export type MapId = keyof typeof MAPS;
/** Its name, if it is one of these. */
export const nameOf = (a: Arena) => (Object.keys(MAPS) as MapId[]).find(k => MAPS[k] === a) ?? null;
/** Breakfloor for a lobby of this size. `teams` is 0 when everyone is on their own. */
export const breakfloorFor = (players: number, teams: number): MapId =>
  !teams ? 'breakfloorAll' : teams > 2 ? 'breakfloorFour' : players <= 4 ? 'breakfloor' : 'breakfloorWide';
/** What was made for a lobby of this size. `teams` is 0 when everyone is on their own. Duels choose for themselves. */
export function madeFor(players: number, teams: number): MapId | null {
  if (!teams) return players <= 6 ? 'crucible' : 'smelter';
  if (teams === 2) return players <= 6 ? 'causeway' : 'railyard';
  return players <= 12 ? 'quarry' : null;
}
