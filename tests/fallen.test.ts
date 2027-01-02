import { expect, it } from 'vitest';
import { Vector3 } from 'three';
import { Stickman } from '../src/render/stickman';
import { emptyInput, World } from '../src/sim/world';

const HEAD = 0;
function body() {
  const w = new World(1);
  while (w.phase === 'countdown') w.step([emptyInput(), emptyInput()]);
  const p = w.players[1],
    man = new Stickman(0xff0000, true),
    at = new Vector3(p.pos.x, p.pos.y, p.pos.z),
    show = (back: boolean, n = 1) => {
      for (let i = 0; i < n; i++) man.show(p, at, w.boxes, 1 / 60, back && !i);
      return man.joints[HEAD].y - p.pos.y;
    };
  return { p, man, show };
}

it('lays down whoever died out of sight, instead of standing them up with their gun', () => {
  const { p, man, show } = body();
  expect(show(false, 30)).toBeGreaterThan(1.3);
  p.alive = false;
  show(true);
  expect(man.dead).toBe(true);
  expect(show(false, 120)).toBeLessThan(0.7);
});

it('takes a late blow while falling, and stands again only once back', () => {
  const { p, man, show } = body();
  show(false, 30);
  p.alive = false;
  show(false, 10);
  man.die(man.joints[2].clone(), new Vector3(1, 0, 0), 8, 1 / 120);
  expect(show(false, 120)).toBeLessThan(0.7);
  expect(man.joints.every(j => Number.isFinite(j.x + j.y + j.z))).toBe(true);
  p.alive = true;
  expect(show(false, 30)).toBeGreaterThan(1.3);
  expect(man.dead).toBe(false);
});
