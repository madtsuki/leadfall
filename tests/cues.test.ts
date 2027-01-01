import { describe, expect, it } from 'vitest';
import { bearing, edge, passes } from '../src/cues';
import { dirFrom, v3 } from '../src/sim/math';

describe('direction marks', () => {
  it('point the way you would turn, whichever way you face', () => {
    for (const yaw of [0, 1.2, -2.5, 9]) {
      const f = dirFrom(yaw, 0),
        me = v3(3, 0, -4);
      const at = (ahead: number, right: number) =>
        v3(me.x + f.x * ahead - f.z * right, 0, me.z + f.z * ahead + f.x * right);
      expect(bearing(yaw, me, at(10, 0))).toBeCloseTo(0);
      expect(bearing(yaw, me, at(0, 10))).toBeCloseTo(Math.PI / 2);
      expect(bearing(yaw, me, at(0, -10))).toBeCloseTo(-Math.PI / 2);
      expect(Math.abs(bearing(yaw, me, at(-10, 0)))).toBeCloseTo(Math.PI);
    }
  });
  it('know a near miss from a shot that stopped short or went elsewhere', () => {
    const me = v3(0, 1, 0);
    expect(passes(me, v3(0, 1, 20), v3(1, 1, -20))).toBeLessThan(1);
    expect(passes(me, v3(0, 1, 20), v3(0, 1, 8))).toBeCloseTo(8);
    expect(passes(me, v3(20, 1, 20), v3(20, 1, -20))).toBeCloseTo(20);
  });
  it('sit on the screen edge the shot came from, at any window size', () => {
    for (const [w, h] of [
      [1920, 911],
      [1000, 600],
      [420, 800],
    ]) {
      expect(edge(0, w, h)).toMatchObject({ x: w / 2, y: 84 });
      expect(edge(Math.PI / 2, w, h).x).toBeCloseTo(w - 20);
      expect(edge(-Math.PI / 2, w, h).x).toBeCloseTo(20);
      expect(edge(Math.PI, w, h).y).toBeCloseTo(h - 20);
      for (let a = -3; a < 3; a += 0.1) {
        const p = edge(a, w, h);
        expect(p.x).toBeGreaterThan(19);
        expect(p.x).toBeLessThan(w - 19);
        expect(p.y).toBeGreaterThan(83);
        expect(p.y).toBeLessThan(h - 19);
      }
    }
  });
});
