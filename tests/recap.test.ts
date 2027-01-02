import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { DT } from '../src/sim/config';
import { MAPS } from '../src/sim/maps';
import { courseOf, Pace } from '../src/sim/recap';
import { World, type WorldOptions } from '../src/sim/world';

const FFA: WorldOptions = { rules: 'ffa', players: 4, target: 99, arena: MAPS.crucible };
/** This many rows of damage given, damage taken, deaths and goals. */
const rows = (n: number, ...r: [number, number, number, number]) => Array.from({ length: n }, () => r);

describe('how a match went', () => {
  it('better, worse, or the same', () => {
    const good = rows(5, 200, 50, 0, 0),
      bad = rows(5, 50, 200, 2, 0);
    expect(courseOf([...bad, ...good])).toMatchObject({ trend: 'up', first: [250, 1000], last: [1000, 250] });
    expect(courseOf([...good, ...bad]).trend).toBe('down');
    expect(courseOf([...good, ...good]).trend).toBe('even');
  });
  it('back and forth', () => {
    const good = rows(2, 300, 50, 0, 0),
      bad = rows(2, 50, 300, 3, 0);
    expect(courseOf([...bad, ...good, ...bad, ...good]).trend).toBe('swing');
  });
  it('nothing is said of too little', () => {
    expect(courseOf([]).trend).toBe('none');
    expect(courseOf(rows(3, 500, 10, 0, 0)).trend).toBe('none');
    expect(courseOf(rows(20, 5, 5, 0, 0)).trend).toBe('none');
  });
  it('dying to the melt and bringing flags home count, and that is said', () => {
    expect(courseOf([...rows(4, 100, 50, 0, 0), ...rows(4, 100, 50, 2, 0)])).toMatchObject({
      trend: 'down',
      more: true,
    });
    expect(courseOf([...rows(4, 50, 100, 1, 0), ...rows(4, 50, 100, 1, 200)])).toMatchObject({
      trend: 'up',
      more: true,
    });
  });
});

describe('titles', () => {
  const ended = (people: boolean[], set: (w: World) => void, o = FFA) => {
    const w = new World(1, o),
      pace = new Pace(w);
    set(w);
    return pace.finish(people);
  };
  it('say why, go to one player each, and to people first', () => {
    const list = ended([false, true, false, false], w => {
      w.stats[0].captures = 3;
      w.stats[1].captures = 1;
      Object.assign(w.stats[2], { kills: 6 }).guns.sniper.kills = 4;
    });
    expect(list[1].titles).toEqual([{ id: 'runner', n: 1, of: 0 }]);
    expect(list[0].titles[0].id).toBe('rounder');
    expect(list[2].titles[0]).toEqual({ id: 'deadeye', n: 4, of: 6 });
    expect(list.map(r => !!r.course)).toEqual([false, true, false, false]);
  });
  it('nobody gets two before everyone could have one', () => {
    const list = ended([true, true, true, true], w => {
      Object.assign(w.stats[0], { captures: 5, held: 300, walls: 20 });
      w.stats[1].walls = 5;
    });
    expect(list[0].titles).toHaveLength(2);
    expect(list[1].titles[0].id).toBe('builder');
  });
});

it(
  'the notes add up to the whole match, however long, and start over for somebody new',
  { timeout: 60_000 },
  () => {
    const w = new World(3, FFA),
      pace = new Pace(w),
      bots = w.players.map((_, i) => new Bot(i, SKILLS.hard, i + 1, [])),
      play = (until: number) => {
        while (w.time < until) {
          w.step(bots.map(b => b.update(w, DT)));
          w.events = [];
          pace.step();
        }
      };
    play(70);
    const before = w.stats[2].damage;
    pace.forget(2);
    play(200);
    const list = pace.finish([true, true, true, true]);
    list.forEach(({ course }, p) => {
      const { bars } = course!,
        gave = bars.reduce((n, b) => n + b[0], 0);
      expect(bars.length).toBeLessThanOrEqual(12);
      expect(Math.abs(gave - (w.stats[p].damage - (p === 2 ? before : 0)))).toBeLessThan(bars.length);
    });
    expect(JSON.stringify(list).length).toBeLessThan(4000);
  },
);
