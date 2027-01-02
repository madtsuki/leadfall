import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/net/bits';
import { readUpload, round, writeUpload } from '../src/net/commands';
import { load } from '../src/settings';
import { HZ, LEAD } from '../src/sim/config';
import { v3 } from '../src/sim/math';
import { emptyInput, type Input, World } from '../src/sim/world';
import { Lab } from './netlab';

function live(seed = 1) {
  const w = new World(seed);
  while (w.phase === 'countdown') w.step([emptyInput(), emptyInput()]);
  w.pickups = [];
  w.scrapTimers.fill(999);
  w.players[0].pos = v3(-20, 0, 20);
  return w;
}
const step = (w: World, i: Partial<Input> = {}, secs = 0) => {
  w.step([{ ...emptyInput(), ...i }, emptyInput()]);
  for (let k = 1; k < secs * HZ; k++) w.step([emptyInput(), emptyInput()]);
};
const loose = (w: World) => w.pickups.reduce((n, q) => n + q.value, 0);

describe('dumping lead', () => {
  it('takes the share asked for, and loses 10 to 15% of that for good', () => {
    const lost: number[] = [];
    for (let seed = 1; seed < 40; seed++) {
      const w = live(seed);
      w.players[0].lead = 200;
      step(w, { dump: 25 });
      expect(w.players[0].lead).toBe(150);
      expect(w.stats[0].dumped).toBe(50);
      lost.push(1 - loose(w) / 50);
    }
    expect(Math.min(...lost)).toBeGreaterThanOrEqual(LEAD.dumpLoss);
    expect(Math.max(...lost)).toBeLessThanOrEqual(LEAD.dumpLossMost);
    expect(Math.max(...lost) - Math.min(...lost)).toBeGreaterThan(0.03);
  });
  it('stays on the floor until you step away and come back', () => {
    const w = live(),
      p = w.players[0];
    p.lead = 100;
    step(w, { dump: 100 }, 3);
    expect(p.lead).toBe(0);
    const left = loose(w);
    p.pos = v3(-10, 0, 20);
    step(w);
    p.pos = v3(-20, 0, 20);
    step(w, {}, 0.2);
    expect(p.lead).toBeCloseTo(left);
    expect(loose(w)).toBe(0);
  });
  it('can be picked up by somebody else at once', () => {
    const w = live(),
      [p, q] = w.players;
    p.lead = 100;
    q.pos = v3(-20, 0, 19);
    const had = q.lead;
    step(w, { dump: 50 }, 2);
    expect(p.lead).toBe(50);
    expect(q.lead).toBeGreaterThan(had + 40);
  });
  it('does nothing with nothing to give, before the fight, or twice at once', () => {
    const w = live(),
      p = w.players[0];
    p.lead = 0.5;
    step(w, { dump: 100 });
    expect([p.lead, w.pickups.length]).toEqual([0.5, 0]);
    p.lead = 1.5;
    step(w, { dump: 50 }, 1);
    expect(p.lead).toBe(0.5);
    p.lead = 100;
    step(w, { dump: 50 });
    step(w, { dump: 50 });
    expect(p.lead).toBe(50);
    const early = new World(1);
    early.step([{ ...emptyInput(), dump: 50 }, emptyInput()]);
    expect(early.players[0].lead).toBe(LEAD.start);
  });
  it('sends the share over the wire, and never more than everything', () => {
    for (const [asked, got] of [
      [10, 10],
      [35, 35],
      [52, 50],
      [100, 100],
      [900, 100],
      [-5, 0],
    ]) {
      // prettier-ignore
      const w = new Writer(),
        input = round({ ...emptyInput(), dump: asked });
      writeUpload(w, { match: 1, got: -1, mask: 0, commands: [{ seq: 5, life: 1, view: 0, input }] });
      expect(readUpload(new Reader(w.done()), 4, 0).commands[0].input.dump).toBe(got);
    }
  });
  it('happens once online, and both sides agree on what is left', () => {
    const lab = new Lab({
      rules: { rules: 'kills', players: 2, teams: 2 },
      people: [0, 1],
      weather: { delay: 40, jitter: 8, loss: 0.05, kind: 'udp' },
    });
    let told = false;
    lab.seats[0].drive = c => {
      const go = !told && c.world.phase === 'live';
      told ||= go;
      return { ...emptyInput(), dump: go ? 50 : 0 };
    };
    lab.run(6);
    const w = lab.host.world;
    expect(told).toBe(true);
    expect(w.stats[0].dumped).toBe(50);
    expect(w.players[0].lead).toBe(50);
    expect(lab.seats[0].client.world.players[0].lead).toBeCloseTo(50);
  });
  it('keeps a saved share only if it makes sense', () => {
    const of = (v: unknown) => load(JSON.stringify({ dumpShare: v }), false).dumpShare;
    expect([of(80), of(0), of(500), of('x'), of(undefined)]).toEqual([80, 50, 50, 50, 50]);
  });
});
