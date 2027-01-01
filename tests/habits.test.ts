import { describe, expect, it } from 'vitest';
import { Habits } from '../src/ai/habits';
import { TILE } from '../src/sim/config';
import { MAPS } from '../src/sim/maps';
import { v3 } from '../src/sim/math';
import { World } from '../src/sim/world';

/** Plays out rounds by hand: when and where player 0 goes under the wall, seen from their own end. Ends swap. */
const match = (rounds: ({ x: number; at: number } | null)[]) => {
  const w = new World(1, { rules: 'rounds', players: 2, arena: MAPS.breakfloor }),
    h = new Habits(w),
    top = w.players[0].pos.y;
  for (const r of rounds) {
    const end = w.round % 2 ? 1 : -1;
    w.players[0].pos = v3(4.5 * end, top, 10.5 * end);
    w.players[1].pos = v3(-4.5 * end, top, -10.5 * end);
    w.phase = 'countdown';
    w.time += 1;
    h.watch();
    w.phase = 'live';
    w.time += r?.at ?? 5;
    w.players[r ? 0 : 1].pos = v3((r?.x ?? 0) * end, top - TILE.tall * 3, 0);
    h.watch();
    w.phase = 'over';
    w.round++;
    w.time += 1;
    h.watch();
  }
  return { w, habit: h.of[0] };
};

describe('learning how somebody plays', () => {
  it('starts from nothing', () => {
    expect(match([]).habit).toEqual({ rounds: 0, waits: 0.5, cross: null, steady: 0 });
  });
  it('picks up where they cross, and how alike their crossings are', () => {
    const same = match(Array(4).fill({ x: -7.5, at: 5 })).habit,
      mixed = match([-9, 9, -6, 7.5].map(x => ({ x, at: 5 }))).habit;
    expect(same.cross!.x).toBeCloseTo(-7.5);
    expect(same.steady).toBeGreaterThan(0.85);
    expect(mixed.steady).toBeLessThan(0.3);
    expect(same.waits).toBeLessThan(0.1);
  });
  it('tells waiting from rushing, and notices when that changes', () => {
    expect(match([null, null, null]).habit.waits).toBeGreaterThan(0.85);
    expect(
      match([
        { x: 0, at: 30 },
        { x: 0, at: 30 },
      ]).habit.waits,
    ).toBeGreaterThan(0.8);
    const turned = match([null, null, { x: 0, at: 4 }, { x: 0, at: 4 }, { x: 0, at: 4 }]).habit;
    expect(turned.waits).toBeLessThan(0.2);
  });
});
