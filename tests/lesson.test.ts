import { expect, test } from 'vitest';
import { Lesson, type Step } from '../src/lesson';
import { PAD, padName, push } from '../src/pad';
import { dist, norm, sub } from '../src/sim/math';
import { emptyInput, type Input, World } from '../src/sim/world';

test('every step of the first run can be done, and only by doing it', () => {
  const w = new World(3, { rules: 'practice' }),
    l = new Lesson(w),
    me = w.players[0];
  const run = (secs: number, f: (i: Input, n: number) => void, step: Step) => {
    expect(l.step).toBe(step);
    for (let n = 0; n < secs * 120; n++) {
      const i = { ...emptyInput(), yaw: me.yaw, pitch: me.pitch };
      f(i, n);
      w.step([i, emptyInput()]);
      const done = l.watch(w.events);
      w.events = [];
      if (done) return;
    }
    throw new Error(`stuck on ${step}`);
  };
  const face = (i: Input, t: { x: number; y: number; z: number }) => {
    const from = { x: me.pos.x, y: me.pos.y + 1.5, z: me.pos.z },
      d = norm(sub(t, from));
    i.yaw = Math.atan2(-d.x, -d.z);
    i.pitch = Math.asin(d.y);
    i.aim = t;
  };
  const dummy = () => ({ x: w.players[1].pos.x, y: 1.1, z: w.players[1].pos.z });
  // Standing still gets nowhere.
  for (let n = 0; n < 120; n++) {
    w.step([emptyInput(), emptyInput()]);
    expect(l.watch(w.events)).toBe(false);
  }
  run(10, (i, n) => ((i.yaw = n / 60), (i.mz = 1)), 'move');
  run(10, (i, n) => ((i.yaw = n / 200), (i.mz = 1), (i.sprint = true), (i.crouch = n % 120 > 100)), 'slide');
  const crate = w.arena.boxes
    .filter(b => b.kind === 'block' && b.max.y > 0.7 && b.max.y < 1.5 && b.min.y < 0.1)
    .map(b => ({ x: (b.min.x + b.max.x) / 2, y: b.max.y, z: (b.min.z + b.max.z) / 2 }))
    .sort((a, b) => dist(a, me.pos) - dist(b, me.pos))[0];
  run(
    20,
    (i, n) => {
      face(i, crate);
      i.mz = 1;
      i.jump = n % 60 < 3;
    },
    'climb',
  );
  // Everything after this needs the dummy in view.
  me.pos = { x: 0, y: 0, z: 3 };
  const shoot = (i: Input, n: number) => (face(i, dummy()), (i.fire = n % 40 < 3));
  run(10, shoot, 'shoot');
  expect(me.lead).toBe(120);
  run(5, (i, n) => void (i.select = n ? null : 'smg'), 'forge');
  expect(me.lead).toBe(80);
  run(
    10,
    (i, n) => {
      const floor = { x: me.pos.x + 1.2, y: 0, z: me.pos.z - 1.2 };
      face(i, floor);
      i.select = n ? null : 'smg';
      i.fire = n < 300;
      i.dig = n >= 300;
    },
    'dig',
  );
  run(5, (i, n) => (face(i, { x: 0, y: 1, z: -9 }), (i.wall = n === 5)), 'wall');
  expect(me.hp).toBe(40);
  run(6, i => void (i.heal = true), 'heal');
  expect(w.stats[0].healed).toBeGreaterThan(50);
  me.pos = { x: 0, y: 0, z: 6 };
  run(20, shoot, 'finish');
  expect(l.step).toBe(null);
  expect(me.infiniteLead).toBe(true);
});

test('controller sticks rest in the middle and reach full at the edge', () => {
  expect(push(0.1, 0.05)).toEqual([0, 0]);
  expect(push(1, 0)[0]).toBeCloseTo(1);
  expect(push(0.5, 0)[0]).toBeLessThan(0.35);
  expect(padName('fire', 'DualSense Wireless Controller')).toBe('R2');
  expect(padName('fire', 'Xbox 360 Controller')).toBe('RT');
  expect(new Set(Object.values(PAD)).size).toBe(Object.keys(PAD).length);
});
