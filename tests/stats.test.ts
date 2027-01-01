import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { DT, HZ, LEAD, WEAPONS } from '../src/sim/config';
import { v3 } from '../src/sim/math';
import { addMatch, loadCareer, newStats, shotsOf } from '../src/sim/stats';
import { emptyInput, type Input, World } from '../src/sim/world';

const live = () => {
  const w = new World(1);
  while (w.phase === 'countdown') w.step([emptyInput(), emptyInput()]);
  return w;
};
const run = (w: World, secs: number, f: Partial<Input>) => {
  for (let i = 0; i < secs * HZ; i++) w.step([{ ...emptyInput(), ...f }, emptyInput()]);
};

describe('match stats', () => {
  it('agree with what happened in a whole bot match', () => {
    const w = new World(3),
      bots = [new Bot(0, SKILLS.normal, 3), new Bot(1, SKILLS.hard, 4)];
    const seen = [0, 1].map(() => ({ shots: 0, dmg: 0, picked: 0, walls: 0, slides: 0 }));
    while (w.phase !== 'matchOver' && w.time < 900) {
      const on = w.phase === 'live',
        hp = w.players.map(p => p.hp);
      w.step(bots.map(b => b.update(w, DT)));
      for (const e of w.events) {
        if (e.t === 'shot' && on) seen[e.p].shots++;
        if (e.t === 'pickup') seen[e.p].picked += e.value;
        if (e.t === 'wall') seen[e.p].walls++;
        if (e.t === 'slide') seen[e.p].slides++;
        if (e.t === 'hit') seen[e.from].dmg += Math.min(e.dmg, hp[e.to]);
      }
      w.events.length = 0;
    }
    w.stats.forEach((s, i) => {
      expect(s.kills).toBe(w.kills[i]);
      expect(s.deaths).toBe(w.deaths[i]);
      // A shot fired on the very step a round is won or lost may fall either side of the line.
      expect(Math.abs(shotsOf(s).shots - seen[i].shots)).toBeLessThanOrEqual(w.round);
      expect(shotsOf(s).hits).toBeLessThanOrEqual(shotsOf(s).shots);
      expect(s.headshots).toBeLessThanOrEqual(shotsOf(s).hits);
      expect(s.damage).toBeCloseTo(w.stats[1 - i].taken, 6);
      expect(Math.abs(s.damage - seen[i].dmg)).toBeLessThan(5);
      expect(s.picked).toBeCloseTo(seen[i].picked, 6);
      expect(s.walls).toBe(seen[i].walls);
      expect(s.slides).toBe(seen[i].slides);
      expect([...Object.values(s.guns), s.melee].reduce((n, g) => n + g.kills, 0)).toBe(s.kills);
      expect(s.distance).toBeGreaterThan(50);
      // Nobody can lose more health than they started with and healed back.
      expect(s.taken).toBeLessThanOrEqual(100 * w.round + s.healed + 1e-6);
    });
  });
  it('counts a shotgun blast as one shot, and overkill as only the health left', () => {
    const w = live(),
      [p, q] = w.players;
    p.pos = v3(-20, 0, 20);
    q.pos = v3(-20, 0, 17);
    p.weapon = 'shotgun';
    p.owned.add('shotgun');
    q.hp = 20;
    run(w, 0.05, { fire: true, aim: v3(-20, 1.1, 17) });
    const s = w.stats[0];
    expect(s.guns.shotgun).toMatchObject({ shots: 1, hits: 1, kills: 1 });
    expect(s.damage).toBeCloseTo(20);
    expect(s.leadShot).toBe(WEAPONS.shotgun.perShot);
    expect(s.streak).toBe(1);
  });
  it('tracks healing and the lead put into guns and walls', () => {
    const w = live(),
      p = w.players[0];
    p.pos = v3(-20, 0, 20);
    p.lead = 200;
    p.hp = 50;
    run(w, 1.5, { heal: true });
    expect(w.stats[0].healed).toBeCloseTo(p.hp - 50, 6);
    expect(w.stats[0].healed).toBeGreaterThan(20);
    w.step([{ ...emptyInput(), select: 'smg' }, emptyInput()]);
    w.step([{ ...emptyInput(), select: 'smg' }, emptyInput()]);
    expect(w.stats[0].leadGuns).toBe(0); // changed your mind: nothing spent
    w.step([{ ...emptyInput(), select: 'smg' }, emptyInput()]);
    run(w, LEAD.forgeTime + 0.1, {});
    expect(w.stats[0].leadGuns).toBe(WEAPONS.smg.forge);
    w.step([{ ...emptyInput(), wall: true }, emptyInput()]);
    expect(w.stats[0]).toMatchObject({ walls: 1, leadWalls: LEAD.wallCost });
  });
});

describe('career totals', () => {
  const match = (kills: number, longest: number) => {
    const s = newStats();
    Object.assign(s, { kills, longest, healed: 10 });
    s.guns.smg.shots = 100;
    return s;
  };
  it('add up, keep bests, and survive saving', () => {
    let c = loadCareer(null);
    addMatch(c, match(4, 30), true);
    c = loadCareer(JSON.stringify(c));
    addMatch(c, match(2, 12), false);
    addMatch(c, match(1, 5)); // left early
    expect(c).toMatchObject({ matches: 2, wins: 1, bestKills: 4 });
    expect(c.total).toMatchObject({ kills: 7, healed: 30, longest: 30 });
    expect(c.total.guns.smg.shots).toBe(300);
  });
  it('treat damaged saves as zero', () => {
    for (const raw of ['nope', 'null', '[]', '{"total":{"kills":"9","guns":7},"wins":-3}'])
      expect(loadCareer(raw)).toEqual(loadCareer(null));
  });
});
