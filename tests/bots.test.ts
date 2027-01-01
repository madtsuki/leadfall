import { describe, expect, it } from 'vitest';
import { DT, HZ } from '../src/sim/config';
import { Bot, SKILLS } from '../src/ai/bot';
import { v3 } from '../src/sim/math';
import { emptyInput, World } from '../src/sim/world';

/** A bot against someone strafing in the open 10 m away who never shoots back. */
export function accuracy(skill: keyof typeof SKILLS, seeds = 40) {
  let shots = 0,
    hits = 0,
    toKill = 0;
  for (let seed = 1; seed <= seeds; seed++) {
    const w = new World(seed),
      bot = new Bot(1, SKILLS[skill], seed);
    while (w.phase === 'countdown') w.step([emptyInput(), bot.update(w, DT)]);
    const place = (id: number, z: number) => {
      w.players[id].pos = v3(-21, 0, z);
      w.players[id].prev = v3(-21, 0, z);
    };
    place(0, 21);
    place(1, 10);
    w.players[0].hp = 1e6;
    let taken = 0,
      t = 0;
    for (; t < HZ * 30 && taken < 100; t++) {
      const me = emptyInput();
      me.mx = Math.floor(t / 80) % 2 ? 1 : -1;
      w.players[1].lead = 150;
      w.step([me, bot.update(w, DT)]);
      for (const e of w.events) {
        if (e.t === 'shot' && e.p === 1) shots++;
        if (e.t === 'hit' && e.to === 0) {
          hits++;
          taken += e.dmg;
        }
      }
      w.events = [];
    }
    toKill += t / HZ / seeds;
  }
  return { hitRate: hits / shots, toKill };
}

describe('bot difficulty', () => {
  it('takes a fair time to kill a strafing player', () => {
    const r = { easy: accuracy('easy'), normal: accuracy('normal'), hard: accuracy('hard') };
    for (const [k, v] of Object.entries(r))
      console.log(`${k}: ${(v.hitRate * 100).toFixed(0)}% of shots hit, ${v.toKill.toFixed(1)}s to kill`);
    expect(r.easy.toKill).toBeGreaterThan(r.normal.toKill);
    expect(r.normal.toKill).toBeGreaterThan(r.hard.toKill);
  });
});
