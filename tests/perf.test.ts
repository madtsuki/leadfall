import { describe, expect, it } from 'vitest';
import { load } from '../src/settings';

const perf = (v: unknown) => load(JSON.stringify({ perf: v }), false).perf;

describe('performance readout setting', () => {
  it('starts off and keeps each view', () => {
    expect(load(null, false).perf).toBe('off');
    for (const v of ['off', 'small', 'full']) expect(perf(v)).toBe(v);
  });

  it('reads the on and off it used to be', () => {
    expect(perf(true)).toBe('full');
    expect(perf(false)).toBe('off');
    expect(perf('sideways')).toBe('off');
  });
});
