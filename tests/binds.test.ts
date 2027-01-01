import { describe, expect, it } from 'vitest';
import { ACTIONS, assign, defaults, nameFor, restore } from '../src/binds';

describe('key bindings', () => {
  it('moves a key off its old action, so one key never does two things', () => {
    const b = defaults();
    expect(assign(b, 'jump', 0, 'KeyC')).toBe('crouch');
    expect(b.jump).toEqual(['KeyC', '']);
    expect(b.crouch).toEqual(['', '']);
  });
  it('can swap an action between its own two slots', () => {
    const b = defaults();
    expect(assign(b, 'forward', 1, 'KeyW')).toBeNull();
    expect(b.forward).toEqual(['', 'KeyW']);
  });
  it('repairs damaged saves, keeping the choices that are valid', () => {
    const b = restore({ jump: ['KeyF', 7], heal: ['KeyF', 'Mouse4'], dig: 'nonsense', fire: ['Escape'] });
    expect(b.jump).toEqual(['KeyF', '']);
    expect(b.heal).toEqual(['', 'Mouse4']);
    expect(b.dig).toEqual(['KeyE', '']);
    expect(b.fire).toEqual(['', '']);
    expect(b.wall).toEqual(['', '']); // its default, F, was given to jump
    const used = ACTIONS.flatMap(a => b[a]).filter(Boolean);
    expect(new Set(used).size).toBe(used.length);
  });
  it('names keys for people', () => {
    const b = defaults();
    expect([nameFor(b, 'forward'), nameFor(b, 'sprint'), nameFor(b, 'sniper'), nameFor(b, 'fire')]).toEqual([
      'W',
      'Shift',
      '4',
      'Left mouse',
    ]);
  });
});
