import { describe, expect, it } from 'vitest';
import { FOUNDRY, mk } from '../src/sim/arena';
import { DT, FOG, HZ, LEAD, NIGHT } from '../src/sim/config';
import { v3 } from '../src/sim/math';
import { emptyInput, World, type WorldOptions } from '../src/sim/world';

const floor = mk('floor', 0, -1, 0, 120, 1, 120);
/** You at the middle facing someone `gap` metres off, at an hour of the match. */
function at(hour: number, gap: number, o: WorldOptions = {}) {
  const arena = { ...FOUNDRY, half: 60, tiles: undefined, scrap: [], boxes: [floor] },
    w = new World(1, { nightfall: true, arena, ...o });
  w.hour = hour;
  w.players.forEach((p, i) => (p.pos = v3(i * 0.01, 0, i ? -gap : 0)));
  return w;
}
const sees = (w: World) => w.spotted([w.players[0]], w.players[1]);
const idle = (w: World, secs: number) => {
  for (let i = 0; i < secs * HZ; i++) w.step(w.players.map(emptyInput), DT);
};

describe('nightfall', () => {
  it('leaves matches without it alone', () => {
    const w = at(1, 80, { nightfall: false });
    expect(w.dark).toBe(0);
    expect(sees(w)).toBe(true);
  });
  it('shortens what you see as it gets dark, and a scope sees further', () => {
    expect(sees(at(0, 80))).toBe(true);
    expect(sees(at(1, NIGHT.far - 1))).toBe(true);
    const w = at(1, NIGHT.far + 5);
    expect(sees(w)).toBe(false);
    Object.assign(w.players[0], { ads: true, weapon: 'sniper' });
    expect(sees(w)).toBe(true);
    const mid = at((NIGHT.from + NIGHT.full) / 2, 1).sight(w.players[1]);
    expect(mid).toBeGreaterThan(NIGHT.far);
    expect(mid).toBeLessThan(NIGHT.day);
  });
  it('gives away whoever fires or stands by a light', () => {
    const w = at(1, 50),
      q = w.players[1];
    q.sinceShot = 0;
    expect(sees(w)).toBe(true);
    q.sinceShot = FOG.shown + 1;
    expect(sees(w)).toBe(false);
    const pile = { id: 1, pos: v3(1, 0, -50), vel: v3(), value: 30, rest: true, born: 0, pile: 0 };
    w.pickups = [pile];
    expect(sees(w)).toBe(true);
    // Scraps give no light.
    w.pickups = [{ ...pile, pile: -1 }];
    expect(sees(w)).toBe(false);
  });
  it('shows light through the dark but not through fog', () => {
    const w = at(1, 50, { fog: true });
    w.pickups = [{ id: 1, pos: v3(1, 0, -50), vel: v3(), value: 30, rest: true, born: 0, pile: 0 }];
    expect(sees(w)).toBe(false);
  });
  it('a cast wall gives light until it has cooled', () => {
    const w = at(1, 50),
      me = w.players[1];
    me.lead = LEAD.wallCost;
    const box = {
      ...mk('wall', 0, 0, -51, 2, 1.9, 0.3),
      turn: { x: 0, z: -51, hx: 1, hz: 0.15, s: 0, c: 1 },
    };
    w.walls = [{ id: 9, owner: 1, box, hp: LEAD.wallHp, full: LEAD.wallHp, yaw: 0, born: 0, mined: 0 }];
    expect(w.lit(me)).toBe(true);
    w.time = NIGHT.wall + 0.1;
    expect(w.lit(me)).toBe(false);
  });
  it('comes with the clock or the score, whichever is further, and never goes back', () => {
    const w = new World(1, { nightfall: true, rules: 'ffa', players: 2, time: 100, target: 10 });
    idle(w, 5);
    expect(w.hour).toBeLessThan(0.06);
    w.points[0] = 8;
    idle(w, 1);
    // Not all at once.
    expect(w.hour).toBeLessThan(0.12);
    idle(w, 18);
    expect(w.hour).toBeCloseTo(0.8, 2);
    expect(w.dark).toBeCloseTo(1, 2);
    w.points[0] = 2;
    idle(w, 1);
    expect(w.hour).toBeCloseTo(0.8, 2);
  });
  it('is dark by the deciding round, and light in the first', () => {
    const w = new World(1, { nightfall: true, rounds: 3 });
    w.turn(1);
    expect(w.dark).toBe(0);
    w.wins = [2, 2];
    w.round = 5;
    for (let i = 0; i < 60; i++) w.turn(1);
    expect(w.dark).toBe(1);
  });
});
