import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { navFor } from '../src/ai/nav';
import { FOUNDRY } from '../src/sim/arena';
import { DT, HZ, PATCH, TILE } from '../src/sim/config';
import { v3 } from '../src/sim/math';
import { emptyInput, type Ev, type Input, World } from '../src/sim/world';

const live = () => {
  const w = new World(1, { rules: 'rounds', players: 2, arena: FOUNDRY });
  while (w.phase === 'countdown') w.step(idle(w));
  w.events = [];
  return w;
};
const idle = (w: World): Input[] => w.players.map(p => ({ ...emptyInput(), yaw: p.yaw, pitch: p.pitch }));
const run = (w: World, seconds: number) => {
  const out: Ev[] = [];
  for (let i = 0; i < seconds * HZ; i++) {
    w.step(idle(w));
    out.push(...w.events.splice(0));
  }
  return out;
};
const broken = (w: World) => w.tiles!.filter(hp => !hp).length;

describe('patches on an ordinary map', () => {
  const patches = FOUNDRY.tiles!;
  it('mend for the next round, and the floor never falls away', () => {
    const w = live();
    w.openTile(0);
    w.openTile(1);
    expect(run(w, 100).some(e => e.t === 'crumble')).toBe(false);
    expect(broken(w)).toBe(2);
    w.mendFloor();
    expect(broken(w)).toBe(0);
  });
  it('mend by themselves where people come back, but never around somebody', () => {
    const w = new World(1, { rules: 'ffa', players: 2, arena: FOUNDRY, time: 0 });
    while (w.phase === 'countdown') w.step(idle(w));
    const gone = patches.findIndex(b => b.plug),
      b = patches[gone],
      me = w.players[0];
    w.openTile(gone);
    me.pos = v3((b.min.x + b.max.x) / 2, 0, 0);
    run(w, PATCH.mend + 1);
    expect(broken(w)).toBe(1);
    me.pos = v3(0, 0, 19);
    run(w, 1);
    expect(broken(w)).toBe(0);
  });
  it('open a way straight through the middle that a body fits', () => {
    const w = live(),
      me = w.players[0];
    me.pos = v3(4.6, 0, 0);
    const go = () => {
      for (let i = 0; i < HZ * 2; i++) {
        const list = idle(w);
        Object.assign(list[0], { yaw: Math.PI / 2, mz: 1 });
        w.step(list);
      }
    };
    go();
    expect(me.pos.x).toBeGreaterThan(4);
    patches.forEach((b, i) => b.plug && w.openTile(i));
    go();
    expect(me.pos.x).toBeLessThan(-4);
    expect(me.pos.y).toBeCloseTo(0, 1);
  });
  it('drop whoever stood on the roof into it', () => {
    const w = live(),
      me = w.players[0],
      i = patches.findIndex(b => !b.plug && b.min.x > 0),
      b = patches[i];
    me.pos = v3((b.min.x + b.max.x) / 2, b.max.y, 0);
    run(w, 0.2);
    expect(me.pos.y).toBeCloseTo(2.4, 1);
    w.openTile(i);
    run(w, 1);
    expect(me.pos.y).toBeCloseTo(0, 1);
  });
  it('bots shoot their way out from inside', () => {
    const w = live(),
      bot = new Bot(0, SKILLS.hard, 3);
    w.players[0].pos = v3(0.5, 0, 0);
    expect(navFor(FOUNDRY).findPath(v3(0.5, 0, 0), v3(12, 0, 0), []).length).toBeGreaterThan(0);
    let out = false;
    for (let i = 0; i < HZ * 20 && !out; i++) {
      const list = idle(w);
      list[0] = bot.update(w, DT);
      w.step(list);
      out = Math.abs(w.players[0].pos.x) > 4.5;
    }
    expect(out).toBe(true);
    expect(broken(w)).toBeGreaterThan(0);
    expect(w.tiles!.every(hp => hp <= TILE.hp)).toBe(true);
  });
});
