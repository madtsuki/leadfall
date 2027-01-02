import { describe, expect, it } from 'vitest';
import { CLEAR, clearance, patch, tagScale } from '../src/clear';

const mid = { x: 500, y: 400 };
describe('marks over the world', () => {
  it('nearly go when they would lie over somebody', () => {
    const body = patch(200, 300, 20, 40);
    expect(clearance(patch(205, 280, 60, 20), [body], mid)).toBe(CLEAR.over);
    expect(clearance(patch(205, 240, 60, 20), [body], mid)).toBe(1);
    // The name of whoever you aim at too: somebody else may be standing behind it.
    expect(clearance(patch(205, 280, 60, 20), [body], mid, true)).toBe(CLEAR.over);
  });
  it('fade towards the crosshair, but for the name of whoever is under it', () => {
    const at = (x: number, aimed = false) => clearance(patch(x, 400, 20, 20), [], mid, aimed);
    expect(at(500)).toBe(CLEAR.aim);
    expect(at(580)).toBeGreaterThan(CLEAR.aim);
    expect(at(580)).toBeLessThan(1);
    expect(at(700)).toBe(1);
    expect(at(500, true)).toBe(1);
  });
  it('get smaller with distance, within reason', () => {
    expect(tagScale(3)).toBe(1);
    expect(tagScale(20)).toBeLessThan(1);
    expect(tagScale(90)).toBe(0.72);
  });
});
