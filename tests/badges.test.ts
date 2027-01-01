import { expect, test } from 'vitest';
import { BADGES, packBadges, unpackBadges } from '../src/sim/badges';
import { generate } from '../src/sim/mapgen';
import { emptyInput, type Ev, World } from '../src/sim/world';
import { isFree } from '../src/sim/arena';
import { MOVE } from '../src/sim/config';

const arena = generate(3, { players: 6, teams: 0 });
function match() {
  const w = new World(1, { rules: 'ffa', players: 6, arena, target: 99, respawn: 3, time: 0 });
  while (w.phase !== 'live') w.step(w.players.map(() => emptyInput()));
  w.events = [];
  const kill = (by: number, of: number, head = false) => {
    Object.assign(w.players[of], { alive: true, safe: 0 });
    const p = w.players[of].pos;
    (w as any).damage(w.players[of], by, 500, head, p, { x: 1, y: 0, z: 0 }, 0);
    return w.events.filter((e): e is Extract<Ev, { t: 'death' }> => e.t === 'death').at(-1)!;
  };
  return { w, kill };
}

test('bursts, runs, payback and ended runs', () => {
  const { w, kill } = match();
  for (const p of w.players) Object.assign(p, { grounded: true, pos: { x: p.id, y: 0, z: 0 } });
  expect(kill(0, 1).badges).toEqual(['first']);
  expect(kill(0, 2).badges).toEqual(['double']);
  w.time += 10;
  const third = kill(0, 3);
  expect(third).toMatchObject({ run: 3, badges: ['warm'], weapon: 'pistol', head: false });
  w.time += 10;
  // Player 1 was killed by 0, who was on a run.
  expect(kill(1, 0).badges).toEqual(['quenched', 'payback']);
  w.time += 10;
  expect(kill(0, 4)).toMatchObject({ run: 1, badges: [] });
  w.time += 10;
  w.players[0].weapon = 'sniper';
  Object.assign(w.players[0], { alive: true, hp: 9, grounded: false });
  w.players[5].pos = { x: 40, y: 0, z: 0 };
  expect(kill(0, 5, true)).toMatchObject({
    head: true,
    badges: ['bullseye', 'longShot', 'closeCall', 'airborne'],
  });
  expect(w.stats[0].badges).toMatchObject({ first: 1, double: 1, warm: 1, bullseye: 1 });
  // Whoever takes over a body starts from nothing.
  kill(2, 3);
  w.afresh(2);
  expect(kill(2, 4)).toMatchObject({ run: 1, badges: [] });
});

test('every badge survives being sent', () => {
  for (const b of BADGES) expect(unpackBadges(packBadges([b]))).toEqual([b]);
  expect(unpackBadges(packBadges(BADGES))).toEqual([...BADGES]);
});

test('nobody comes back inside a wall', () => {
  const { w, kill } = match();
  const starts = arena.open ?? arena.spawns;
  // Block every start but one.
  for (const s of starts.slice(1)) {
    w.boxes.push({
      kind: 'wall',
      min: { x: s.pos.x - 0.5, y: s.pos.y, z: s.pos.z - 0.5 },
      max: { x: s.pos.x + 0.5, y: s.pos.y + 2, z: s.pos.z + 0.5 },
    } as (typeof w.boxes)[number]);
  }
  for (let n = 0; n < 5; n++) {
    kill(0, 1);
    w.events = [];
    for (let i = 0; i < 120 * 4 && !w.events.some(e => e.t === 'spawn' && e.p === 1); i++) {
      w.events = [];
      w.step(w.players.map(() => emptyInput()));
    }
    const p = w.players[1].pos;
    expect(w.players[1].alive).toBe(true);
    expect(isFree(w.boxes, p.x, p.y + 0.01, p.z, MOVE.halfWidth, MOVE.stand)).toBe(true);
  }
});
