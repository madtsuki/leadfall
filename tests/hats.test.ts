import { describe, expect, it } from 'vitest';
import { available, easter, lastDay, seasonal, worn } from '../src/hats';
import { load } from '../src/settings';

const on = (y: number, m: number, d: number) => available(new Date(y, m - 1, d, 23, 30)).filter(seasonal);

describe('hats', () => {
  it('knows when Easter is', () => {
    const day = (y: number) => [easter(y).getMonth() + 1, easter(y).getDate()];
    expect([2024, 2025, 2026, 2027, 2038].map(day)).toEqual([
      [3, 31],
      [4, 20],
      [4, 5],
      [3, 28],
      [4, 25],
    ]);
  });
  it('offers seasonal hats only in season, also across New Year', () => {
    expect(on(2026, 12, 31)).toEqual(['party', 'santa']);
    expect(on(2027, 1, 1)).toEqual(['party', 'santa']);
    expect(on(2027, 1, 3)).toEqual(['party']);
    expect(on(2027, 1, 4)).toEqual([]);
    expect(on(2026, 10, 31)).toEqual(['pumpkin']);
    expect(on(2026, 3, 17)).toEqual(['clover']);
    expect(on(2026, 4, 5)).toEqual(['bunny']);
    expect(on(2026, 7, 1)).toEqual([]);
    expect(lastDay('party', new Date(2026, 11, 31))).toEqual(new Date(2027, 0, 3));
  });
  it('comes off out of season but stays chosen', () => {
    const s = load('{"hat":"santa","hatColor":"blue"}', false);
    expect([s.hat, s.hatColor]).toEqual(['santa', 'blue']);
    expect(worn(s.hat, new Date(2026, 6, 1))).toBe('none');
    expect(worn(s.hat, new Date(2026, 11, 25))).toBe('santa');
    expect(load('{"hat":"fez"}', false).hat).toBe('none');
    expect(load('{"hatWay":"back"}', false).hatWay).toBe('back');
    expect(load('{"hatWay":"up"}', false).hatWay).toBe('front');
  });
});
