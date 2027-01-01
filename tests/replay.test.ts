import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { Tape } from '../src/replay';
import { DT } from '../src/sim/config';
import { World } from '../src/sim/world';

describe('death replays', () => {
  it('play back exactly what happened, while the match goes on', () => {
    const w = new World(3),
      bots = [0, 1].map(i => new Bot(i, SKILLS.hard, i, [])),
      tape = new Tape();
    const real: { t: number; x: number; yaw: number }[] = [];
    let died = 0,
      victim = -1;
    const tick = () => {
      w.step(bots.map(b => b.update(w, DT)));
      tape.record(w, w.events);
      for (const e of w.events) if (e.t === 'death' && !died) [died, victim] = [w.time, e.p];
      w.events = [];
      real.push({ t: w.time, x: w.players[0].pos.x, yaw: w.players[0].yaw });
    };
    while (!died && w.time < 200) tick();
    while (w.time < died + 0.5) tick();
    const film = tape.cut(died - 2, died + 0.4)!;
    for (let i = 0; i < 90; i++) tick(); // the tape rolls on, the film must not change
    expect(film.t).toBeCloseTo(died - 2, 1);
    let deaths = 0;
    while (!film.done) {
      deaths += film.play(1 / 144).filter(e => e.t === 'death').length;
      const p = film.players()[0],
        near = real.reduce((a, b) => (Math.abs(b.t - film.t) < Math.abs(a.t - film.t) ? b : a));
      expect(Math.abs(p.pos.x - near.x)).toBeLessThan(0.15);
    }
    expect(deaths).toBe(1);
    expect(film.players()[victim].alive).toBe(false);
  });
  it('has nothing to show when there is too little on the tape', () => {
    expect(new Tape().cut(0, 5)).toBeNull();
  });
});
