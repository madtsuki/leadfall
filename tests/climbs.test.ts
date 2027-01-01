import { describe, expect, it } from 'vitest';
import { Tape } from '../src/replay';
import { type Climb, climbAt, climbFor, CLIMBS } from '../src/render/climbs';
import { FOUNDRY, mk } from '../src/sim/arena';
import { MOVE } from '../src/sim/config';
import { emptyInput, type Player, World } from '../src/sim/world';

/** Climbs a block this high, and hands over the player at every step of it. */
function climb(high: number, each: (p: Player, w: World) => void) {
  const boxes = [...FOUNDRY.boxes.filter(b => b.kind === 'floor'), mk('block', 0, 0, 0, 4, high, 4)];
  const w = new World(1, { arena: { ...FOUNDRY, boxes } });
  while (w.phase === 'countdown') w.step([emptyInput(), emptyInput()]);
  const p = w.players[0];
  p.pos = { x: 0, y: 0, z: 2.34 };
  for (let i = 0; i < 200; i++) {
    const was = !!p.mantle;
    w.step([{ ...emptyInput(), mz: 1, jump: i > 10 }, emptyInput()]);
    if (p.mantle) each(p, w);
    else if (was) return p;
  }
  throw new Error('never got up');
}
const HIGH: Climb[] = ['climb', 'press'];
const suits = (kind: Climb) => (HIGH.includes(kind) ? 2.4 : 1.2);

describe('climbs', () => {
  it('suits the wall and the speed, and takes turns', () => {
    const pick = (rise: number, speed: number) =>
      new Set([0, 1, 2, 3, 4, 5].map(n => climbFor(rise, speed, n)));
    expect(pick(0.9, 8)).toEqual(new Set(['speed', 'kong']));
    expect(pick(0.9, 0)).toEqual(new Set(['step', 'hop']));
    expect(pick(1.5, 8)).toEqual(new Set(['climb', 'press']));
    expect(pick(1.5, 0)).toEqual(new Set(['climb', 'press']));
  });
  it('keeps feet out of the wall and planted hands still', () => {
    for (const kind of CLIMBS)
      for (const mirror of [false, true]) {
        const held: number[][] = [];
        climb(suits(kind), p => {
          const m = p.mantle!,
            edge = { up: p.pos.y - m.to.y, past: m.from.z - 0.37 - p.pos.z };
          const pose = climbAt(kind, m.t, edge, mirror);
          for (const q of [pose.pelvis, ...pose.hands, ...pose.feet])
            expect(q.every(Number.isFinite)).toBe(true);
          for (const f of pose.feet)
            expect(f[1] + edge.up > 0.044 || f[2] + edge.past < -0.069, `${kind} ${m.t} ${f}`).toBe(true);
          if (m.t > 0.17 && m.t < 0.33) {
            const [x, y, z] = pose.hands[0];
            held.push([x, y + edge.up, z + edge.past]);
          }
        });
        expect(held.length).toBeGreaterThan(3);
        for (const h of held) h.forEach((v, n) => expect(v).toBeCloseTo(held[0][n], 5));
      }
  });
  it('ends every climb on its feet', () => {
    const top = { up: 0, past: 0.2 };
    for (const pose of CLIMBS.map(k => climbAt(k, 1, top))) {
      expect(Math.min(pose.feet[0][1], pose.feet[1][1])).toBeCloseTo(0.045);
      expect(pose.pelvis[1]).toBeGreaterThan(0.8);
      expect(Math.cos(pose.tip)).toBeGreaterThan(0.9);
      expect(Math.cos(pose.side)).toBeGreaterThan(0.9);
    }
  });
  it('is as low a target as it looks, and upright again on top', () => {
    for (const high of [1.2, 2.4]) {
      const seen = new Set<number>();
      const p = climb(high, q => seen.add(q.height));
      expect(seen).toEqual(new Set([MOVE.stand, MOVE.crouch]));
      expect(p.height).toBe(MOVE.stand);
    }
  });
  it('is recorded as it went, not as it ended', () => {
    const tape = new Tape();
    climb(2.4, (_, w) => tape.record(w, []));
    const film = tape.cut(0, Infinity);
    expect(film).not.toBeNull();
    expect(film!.players()[0].mantle!.t).toBeLessThan(0.1);
  });
});
