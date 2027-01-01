import type { Move, Spot } from './dances';

/**
 * Ways up a wall. Each ends standing on top, as the climb itself does. Low at a run: a `speed` vault off one hand, or a
 * `kong` over both. Low from standing: a `step` up with a hand down, or a `hop` between both hands. High: `climb` kicks
 * off the wall and hooks a foot over, `press` pulls up and pushes over with the feet together.
 */
export const CLIMBS = ['speed', 'kong', 'step', 'hop', 'climb', 'press'] as const;
export type Climb = (typeof CLIMBS)[number];

/** Climbs of at least this are high: arms first, rather than a vault. */
export const HIGH = 1.3;
/** Into the wall faster than this, in m/s, you carry it over the top. */
const RUNNING = 3;

/** The two that suit this wall and speed take turns. */
export function climbFor(rise: number, speed: number, turn: number): Climb {
  const fit: Climb[] =
    rise >= HIGH ? ['climb', 'press'] : speed > RUNNING ? ['speed', 'kong'] : ['step', 'hop'];
  return fit[turn % fit.length];
}

/** Where the feet are from the edge being climbed: how far above its top, and how far past it. Both start negative. */
export interface Edge {
  up: number;
  past: number;
}
export interface Hold extends Move {
  /** The right hand keeps the gun instead of putting it away. */
  armed: boolean;
}

type Num = number | number[];
type Keys<T> = [t: number, at: T][];

/** A smooth line through every key. It eases at both ends and never stops in between. */
function along<T extends Num>(keys: Keys<T>, t: number): T {
  const last = keys.length - 1;
  if (t <= keys[0][0]) return keys[0][1];
  if (t >= keys[last][0]) return keys[last][1];
  let i = 0;
  while (keys[i + 1][0] < t) i++;
  const [ta, a] = keys[i],
    [tb, b] = keys[i + 1],
    span = tb - ta,
    u = (t - ta) / span;
  const at = (q: T, n: number) => (typeof q === 'number' ? q : q[n]);
  // No overshoot: a part that turns round at a key, or holds still from one to the next, has no speed there.
  const slope = (k: number, n: number) => {
    if (k === 0 || k === last) return 0;
    const into = (at(keys[k][1], n) - at(keys[k - 1][1], n)) / (keys[k][0] - keys[k - 1][0]),
      out = (at(keys[k + 1][1], n) - at(keys[k][1], n)) / (keys[k + 1][0] - keys[k][0]);
    return into * out <= 0 ? 0 : (2 * into * out) / (into + out);
  };
  const one = (n: number) =>
    at(a, n) * (1 + 2 * u) * (1 - u) ** 2 +
    slope(i, n) * span * u * (1 - u) ** 2 +
    at(b, n) * u * u * (3 - 2 * u) +
    slope(i + 1, n) * span * u * u * (u - 1);
  return (typeof a === 'number' ? one(0) : a.map((_, n) => one(n))) as T;
}

const both = (f: (side: number) => Spot): [Spot, Spot] => [f(-1), f(1)];
const SOLE = 0.045;
/** How close to the face of the wall a foot below the top may come. */
const FACE = 0.07;

/** One moment of a climb: `t` goes from 0 to 1. Spots are from where the player stands, as in an emote. */
export function climbAt(kind: Climb, t: number, edge: Edge, mirror = false): Hold {
  /** A spot fixed to the wall: right, above its top, and past its edge. */
  const on = (x: number, y: number, z: number): Spot => [x, y - edge.up, z - edge.past];
  const m = MOVES[kind](t, on);
  m.feet = [[...m.feet[0]], [...m.feet[1]]];
  m.hands = [[...m.hands[0]], [...m.hands[1]]];
  // A foot goes over the edge, not through it.
  for (const f of m.feet) {
    const past = f[2] + edge.past,
      under = SOLE - (f[1] + edge.up);
    if (under <= 0 || past <= -FACE) continue;
    if (under < past + FACE) f[1] += under;
    else f[2] -= past + FACE;
  }
  for (const h of m.hands) if (h[2] + edge.past > 0) h[1] = Math.max(h[1], 0.03 - edge.up);
  return mirror && !m.armed ? flip(m) : m;
}

function flip(m: Hold): Hold {
  const x = ([x, y, z]: Spot): Spot => [-x, y, z],
    swap = ([l, r]: [Spot, Spot]): [Spot, Spot] => [x(r), x(l)];
  return {
    ...m,
    pelvis: x(m.pelvis),
    side: -m.side,
    turn: -m.turn,
    hands: swap(m.hands),
    feet: swap(m.feet),
    knees: swap(m.knees),
    elbows: swap(m.elbows),
  };
}

type On = (x: number, y: number, z: number) => Spot;

const MOVES: Record<Climb, (t: number, on: On) => Hold> = {
  // Left hand down, both legs swung past on the right, gun held clear.
  speed: (t, on) => ({
    pelvis: along<Spot>(
      [
        [0, [0, 0.85, 0]],
        [0.25, [0.1, 0.5, -0.12]],
        [0.5, [0.14, 0.4, -0.1]],
        [0.74, [0.06, 0.56, -0.04]],
        [1, [0, 0.84, 0]],
      ],
      t,
    ),
    tip: along(
      [
        [0, 0.25],
        [0.25, 0.45],
        [0.5, 0.4],
        [1, 0.22],
      ],
      t,
    ),
    side: along(
      [
        [0, 0],
        [0.25, -0.6],
        [0.5, -0.72],
        [0.76, -0.3],
        [1, 0],
      ],
      t,
    ),
    turn: along(
      [
        [0, 0],
        [0.3, 0.3],
        [0.6, 0.2],
        [1, 0],
      ],
      t,
    ),
    nod: [0.05, 0.02],
    hands: [
      along<Spot>(
        [
          [0, [-0.25, 1.1, 0.35]],
          [0.12, on(-0.34, 0.03, 0.03)],
          [0.56, on(-0.34, 0.03, 0.03)],
          [0.78, [-0.42, 0.8, -0.15]],
          [1, [-0.3, 0.95, 0.1]],
        ],
        t,
      ),
      along<Spot>(
        [
          [0, [0.3, 1.1, 0.3]],
          [0.3, [0.34, 1.05, 0.3]],
          [0.6, [0.3, 1.05, 0.38]],
          [1, [0.24, 1.2, 0.4]],
        ],
        t,
      ),
    ],
    feet: [
      along<Spot>(
        [
          [0, [-0.08, 0.2, 0]],
          [0.28, [0.5, 0.45, -0.25]],
          [0.5, [0.68, 0.45, 0.08]],
          [0.76, [0.24, 0.32, 0.44]],
          [1, [-0.07, SOLE, 0.42]],
        ],
        t,
      ),
      along<Spot>(
        [
          [0, [0.1, 0.1, -0.3]],
          [0.28, [0.66, 0.3, -0.45]],
          [0.5, [0.8, 0.3, -0.08]],
          [0.76, [0.44, 0.28, 0.08]],
          [1, [0.1, 0.3, -0.28]],
        ],
        t,
      ),
    ],
    knees: [
      [0.2, 0.6, 0.7],
      [0.3, 0.5, 0.7],
    ],
    elbows: [
      [-0.7, 0.1, -0.7],
      [0.7, -0.6, -0.4],
    ],
    toes: along(
      [
        [0, 0.3],
        [0.4, 0.7],
        [1, 0],
      ],
      t,
    ),
    armed: true,
  }),

  // Both hands down and the knees through between them.
  kong: (t, on) => ({
    pelvis: along<Spot>(
      [
        [0, [0, 0.85, -0.05]],
        [0.24, [0, 0.66, -0.34]],
        [0.5, [0, 0.6, -0.25]],
        [0.76, [0, 0.58, -0.08]],
        [1, [0, 0.84, 0]],
      ],
      t,
    ),
    tip: along(
      [
        [0, 0.4],
        [0.24, 1.1],
        [0.5, 0.9],
        [0.76, 0.35],
        [1, 0.22],
      ],
      t,
    ),
    side: 0,
    turn: 0,
    nod: [0.02, 0.05],
    hands: both(s =>
      along<Spot>(
        [
          [0, [s * 0.2, 1.2, 0.4]],
          [0.12, on(s * 0.2, 0.03, 0.06)],
          [0.42, on(s * 0.2, 0.03, 0.06)],
          [0.64, [s * 0.36, 0.65, -0.25]],
          [1, [s * 0.3, 0.95, 0.08]],
        ],
        t,
      ),
    ),
    feet: [
      along<Spot>(
        [
          [0, [-0.1, 0.2, -0.3]],
          [0.24, [-0.12, 0.42, -0.9]],
          [0.5, [-0.1, 0.32, -0.1]],
          [0.74, [-0.1, 0.26, 0.42]],
          [1, [-0.08, SOLE, 0.4]],
        ],
        t,
      ),
      along<Spot>(
        [
          [0, [0.1, 0.12, -0.35]],
          [0.24, [0.12, 0.34, -0.95]],
          [0.5, [0.1, 0.28, -0.16]],
          [0.74, [0.1, 0.24, 0.28]],
          [1, [0.08, 0.16, -0.22]],
        ],
        t,
      ),
    ],
    knees: [
      [-0.15, 0.5, 1],
      [0.15, 0.5, 1],
    ],
    elbows: both(s => [s * 0.6, 0.1, -0.8]),
    toes: along(
      [
        [0, 0.5],
        [0.25, 1],
        [0.6, 0.4],
        [1, 0],
      ],
      t,
    ),
    armed: false,
  }),

  // One hand and the far foot on top, the other leg follows.
  step: (t, on) => ({
    pelvis: along<Spot>(
      [
        [0, [0, 0.85, 0]],
        [0.3, [0.04, 0.58, -0.14]],
        [0.55, [0.05, 0.55, -0.04]],
        [0.8, [0.03, 0.74, 0]],
        [1, [0, 0.9, 0]],
      ],
      t,
    ),
    tip: along(
      [
        [0, 0.2],
        [0.3, 0.85],
        [0.55, 0.7],
        [0.8, 0.32],
        [1, 0.05],
      ],
      t,
    ),
    side: along(
      [
        [0, 0],
        [0.3, -0.3],
        [0.55, -0.2],
        [1, 0],
      ],
      t,
    ),
    turn: along(
      [
        [0, 0],
        [0.35, -0.3],
        [1, 0],
      ],
      t,
    ),
    nod: [0.04, 0.03],
    hands: [
      along<Spot>(
        [
          [0, [-0.25, 1, 0.3]],
          [0.12, on(-0.28, 0.03, 0.03)],
          [0.44, on(-0.28, 0.03, 0.03)],
          [0.68, [-0.36, 0.78, -0.05]],
          [1, [-0.28, 0.95, 0.06]],
        ],
        t,
      ),
      along<Spot>(
        [
          [0, [0.28, 1.1, 0.3]],
          [0.35, [0.36, 1, 0.3]],
          [1, [0.22, 1.2, 0.38]],
        ],
        t,
      ),
    ],
    feet: [
      along<Spot>(
        [
          [0, [-0.1, 0.05, -0.05]],
          [0.34, [-0.12, 0.06, -0.38]],
          [0.64, [-0.13, 0.36, 0]],
          [0.84, [-0.12, 0.22, 0.16]],
          [1, [-0.13, SOLE, 0.1]],
        ],
        t,
      ),
      along<Spot>(
        [
          [0, [0.1, 0.2, 0]],
          [0.28, on(0.14, SOLE, 0.14)],
          [1, on(0.14, SOLE, 0.14)],
        ],
        t,
      ),
    ],
    knees: [
      [-0.25, 0.3, 1],
      [0.35, 0.4, 1],
    ],
    elbows: [
      [-0.7, 0.1, -0.7],
      [0.7, -0.6, -0.4],
    ],
    toes: along(
      [
        [0, 0.3],
        [0.45, 0.6],
        [1, 0],
      ],
      t,
    ),
    armed: true,
  }),

  // A push off both hands, the feet tucked up between them.
  hop: (t, on) => ({
    pelvis: along<Spot>(
      [
        [0, [0, 0.85, 0]],
        [0.28, [0, 0.68, -0.28]],
        [0.55, [0, 0.55, -0.14]],
        [0.78, [0, 0.64, -0.03]],
        [1, [0, 0.9, 0]],
      ],
      t,
    ),
    tip: along(
      [
        [0, 0.25],
        [0.28, 1],
        [0.55, 0.85],
        [0.78, 0.4],
        [1, 0.04],
      ],
      t,
    ),
    side: 0,
    turn: 0,
    nod: [0.03, 0.04],
    hands: both(s =>
      along<Spot>(
        [
          [0, [s * 0.2, 1.1, 0.35]],
          [0.12, on(s * 0.24, 0.03, 0.05)],
          [0.48, on(s * 0.24, 0.03, 0.05)],
          [0.72, [s * 0.34, 0.75, 0.05]],
          [1, [s * 0.28, 0.95, 0.06]],
        ],
        t,
      ),
    ),
    feet: both(s =>
      along<Spot>(
        [
          [0, [s * 0.1, 0.05, -0.05]],
          [0.28, [s * 0.11, 0.18, -0.42]],
          [0.52, [s * 0.11, 0.26, -0.14]],
          [0.68, [s * 0.12, 0.06, 0.06]],
          [1, [s * 0.11, SOLE, s * -0.05]],
        ],
        t,
      ),
    ),
    knees: both(s => [s * 0.25, 0.4, 1]),
    elbows: both(s => [s * 0.8, 0.1, -0.6]),
    toes: along(
      [
        [0, 0.3],
        [0.35, 0.8],
        [0.68, 0.1],
        [1, 0],
      ],
      t,
    ),
    armed: false,
  }),

  // A kick off the face, the other foot hooked over, and up.
  climb: (t, on) => {
    const kick = on(0.09, -0.8, -FACE - 0.01),
      hook = on(-0.22, SOLE, 0.06);
    return {
      pelvis: along<Spot>(
        [
          [0, [0, 0.88, -0.03]],
          [0.2, [0, 0.85, -0.06]],
          [0.42, [0.02, 0.6, -0.17]],
          [0.64, [-0.02, 0.52, -0.06]],
          [0.82, [-0.02, 0.66, 0]],
          [1, [0, 0.86, 0]],
        ],
        t,
      ),
      tip: along(
        [
          [0, 0.05],
          [0.2, 0.15],
          [0.42, 0.95],
          [0.64, 0.8],
          [1, 0.12],
        ],
        t,
      ),
      side: along(
        [
          [0, 0],
          [0.5, -0.12],
          [1, 0],
        ],
        t,
      ),
      turn: along(
        [
          [0, 0],
          [0.2, 0.15],
          [0.55, -0.2],
          [1, 0],
        ],
        t,
      ),
      nod: [0.04, 0.03],
      hands: [
        along<Spot>(
          [
            [0, [-0.2, 1.75, 0.3]],
            [0.1, on(-0.24, 0.03, 0.04)],
            [0.48, on(-0.24, 0.03, 0.04)],
            [0.72, [-0.36, 0.8, -0.05]],
            [1, [-0.28, 0.96, 0.1]],
          ],
          t,
        ),
        along<Spot>(
          [
            [0, [0.2, 1.7, 0.28]],
            [0.13, on(0.22, 0.03, 0.04)],
            [0.56, on(0.22, 0.03, 0.04)],
            [0.8, [0.32, 0.7, 0]],
            [1, [0.27, 0.95, 0.05]],
          ],
          t,
        ),
      ],
      feet: [
        along<Spot>(
          [
            [0, [-0.12, 0.1, -0.25]],
            [0.2, [-0.14, 0.55, 0.12]],
            [0.42, hook],
            [0.86, hook],
            [1, [-0.1, SOLE, -0.1]],
          ],
          t,
        ),
        along<Spot>(
          [
            [0, [0.09, 0.15, 0.2]],
            [0.07, kick],
            [0.2, kick],
            [0.42, [0.12, 0.08, -0.45]],
            [0.64, [0.14, 0.36, -0.08]],
            [0.84, [0.1, 0.2, 0.25]],
            [1, [0.09, SOLE, 0.18]],
          ],
          t,
        ),
      ],
      knees: [
        [-0.4, 0.4, 1],
        [0.2, 0.3, 1],
      ],
      elbows: both(s => [s * 0.75, -0.35, -0.6]),
      toes: along(
        [
          [0, -0.4],
          [0.2, -0.5],
          [0.45, 0.7],
          [0.8, 0.1],
          [1, 0],
        ],
        t,
      ),
      armed: false,
    };
  },

  // A straight pull up, a push over the top, and the feet brought up together.
  press: (t, on) => ({
    pelvis: along<Spot>(
      [
        [0, [0, 0.88, -0.05]],
        [0.18, [0, 0.86, -0.08]],
        [0.42, [0, 0.62, -0.22]],
        [0.62, [0, 0.5, -0.14]],
        [0.8, [0, 0.62, -0.02]],
        [1, [0, 0.9, 0]],
      ],
      t,
    ),
    tip: along(
      [
        [0, 0.02],
        [0.18, 0.05],
        [0.42, 0.95],
        [0.62, 0.85],
        [0.8, 0.4],
        [1, 0.04],
      ],
      t,
    ),
    side: 0,
    turn: 0,
    nod: [0.03, 0.04],
    hands: both(s =>
      along<Spot>(
        [
          [0, [s * 0.18, 1.75, 0.3]],
          [0.1, on(s * 0.23, 0.03, 0.04)],
          [0.55, on(s * 0.23, 0.03, 0.04)],
          [0.78, [s * 0.33, 0.78, 0.04]],
          [1, [s * 0.28, 0.95, 0.06]],
        ],
        t,
      ),
    ),
    feet: both(s =>
      along<Spot>(
        [
          [0, [s * 0.07, 0.06, -0.05]],
          [0.2, [s * 0.07, 0.04, -0.16]],
          [0.42, [s * 0.1, 0.02, -0.36]],
          [0.6, [s * 0.11, 0.22, -0.16]],
          [0.74, [s * 0.12, 0.06, 0.06]],
          [1, [s * 0.11, SOLE, s * -0.05]],
        ],
        t,
      ),
    ),
    knees: both(s => [s * 0.25, 0.4, 1]),
    elbows: both(s => [s * 0.75, -0.3, -0.65]),
    toes: along(
      [
        [0, 0.5],
        [0.3, 0.8],
        [0.74, 0.1],
        [1, 0],
      ],
      t,
    ),
    armed: false,
  }),
};
