import { describe, expect, it } from 'vitest';
import { load } from '../src/settings';
import type { WeaponId } from '../src/sim/config';
import { cycle, ranDry } from '../src/swap';

const hands = (weapon: WeaponId, lead: number, ...more: WeaponId[]) => ({
  weapon,
  lead,
  alive: true,
  forge: null,
  owned: new Set<WeaponId>(['pistol', weapon, ...more]),
});

describe('switching guns', () => {
  it('goes round the guns you own, in either direction, skipping the rest', () => {
    const p = hands('pistol', 50, 'sniper', 'shotgun');
    expect(cycle(p, 1)).toBe('shotgun');
    expect(cycle(p, 2)).toBe('sniper');
    expect(cycle(p, -1)).toBe('sniper');
    expect(cycle(p, 3)).toBeNull();
    expect(cycle(hands('pistol', 200), 1)).toBeNull();
    expect(cycle({ ...p, forge: { weapon: 'smg', t: 0.2 } }, 1)).toBeNull();
  });
  it('falls back to the pistol once lead runs out, but lets you pick up an empty gun', () => {
    expect(ranDry(hands('shotgun', 3), 7, false)).toBe(true);
    expect(ranDry(hands('shotgun', 3), 3, false)).toBe(false);
    expect(ranDry(hands('shotgun', 3), 3, true)).toBe(true);
    expect(ranDry(hands('shotgun', 40), 44, false)).toBe(false);
    expect(ranDry(hands('pistol', 0), 0, true)).toBe(false);
  });
  it('is on unless turned off', () => {
    expect(load(null, false).pistolWhenOut).toBe(true);
    expect(load('{"pistolWhenOut":false}', false).pistolWhenOut).toBe(false);
  });
});
