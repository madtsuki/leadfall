import { describe, expect, it } from 'vitest';
import { DT, HZ } from '../src/sim/config';
import { Bot, SKILLS } from '../src/ai/bot';
import { v3, wrapAngle } from '../src/sim/math';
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

/** Seconds until a bot facing `away` radians from you first fires, with you 12 m off in the open. */
function untilShot(skill: keyof typeof SKILLS, away: number, hit: boolean) {
  const all: number[] = [];
  for (let seed = 1; seed <= 30; seed++) {
    const w = new World(seed),
      bot = new Bot(1, SKILLS[skill], seed);
    while (w.phase === 'countdown') w.step([emptyInput(), emptyInput()]);
    const [me, it] = w.players;
    me.pos = v3(-21, 0, 21);
    it.pos = v3(-21, 0, 9);
    me.hp = it.hp = 1e6;
    it.owned.add('smg');
    it.weapon = 'smg';
    it.yaw = Math.PI + away;
    me.sinceShot = 9;
    let t = 0;
    it.lead = 200;
    for (let on = true; on && t < HZ * 8; t++) {
      if (hit && t === 12) w.struck[1] = { by: 0, at: w.time, dir: v3(0, 0, -1) };
      w.step([emptyInput(), bot.update(w, DT)]);
      on = !w.events.some(e => e.t === 'shot' && e.p === 1);
      w.events = [];
    }
    all.push(t / HZ);
  }
  return all.sort((a, b) => a - b)[15];
}

describe('bots can be surprised', () => {
  it('takes longer to answer a shot from behind than someone in front', () => {
    for (const k of ['easy', 'normal', 'hard'] as const) {
      const front = untilShot(k, 0, false),
        behind = untilShot(k, Math.PI, true);
      console.log(
        `${k}: first shot back after ${front.toFixed(2)}s in front, ${behind.toFixed(2)}s from behind`,
      );
      expect(behind).toBeGreaterThan(front + SKILLS[k].lost);
    }
  });
  it('never turns faster than it can', () => {
    const w = new World(4),
      bot = new Bot(1, SKILLS.normal, 4);
    let was = NaN,
      fastest = 0;
    for (let t = 0; t < HZ * 30; t++) {
      const i = bot.update(w, DT);
      if (w.phase === 'live' && w.players[1].alive && !Number.isNaN(was))
        fastest = Math.max(fastest, Math.abs(wrapAngle(i.yaw - was)) / DT);
      was = w.phase === 'live' && w.players[1].alive ? i.yaw : NaN;
      w.step([emptyInput(), i]);
    }
    expect(fastest).toBeLessThanOrEqual(SKILLS.normal.swing + 1e-6);
  });
});

describe('bot difficulty', () => {
  it('takes a fair time to kill a strafing player', () => {
    const r = { easy: accuracy('easy'), normal: accuracy('normal'), hard: accuracy('hard') };
    for (const [k, v] of Object.entries(r))
      console.log(`${k}: ${(v.hitRate * 100).toFixed(0)}% of shots hit, ${v.toKill.toFixed(1)}s to kill`);
    expect(r.easy.toKill).toBeGreaterThan(r.normal.toKill);
    expect(r.normal.toKill).toBeGreaterThan(r.hard.toKill);
  });
});
