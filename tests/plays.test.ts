import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { Host } from '../src/net/host';
import { type About, type Clip, develop, Reel } from '../src/net/reel';
import { DT } from '../src/sim/config';
import { MAPS } from '../src/sim/maps';
import { Judge, type Play, PLAY } from '../src/sim/plays';
import { type Ev, World, type WorldOptions } from '../src/sim/world';

const V = { x: 0, y: 0, z: 0 };
const kill = (by: number, p: number, more: Partial<Extract<Ev, { t: 'death' }>> = {}): Ev => ({
  t: 'death',
  p,
  by,
  pos: V,
  dir: V,
  force: 1,
  weapon: 'pistol',
  head: false,
  run: 1,
  badges: [],
  ...more,
});

/** Says what happened and when, and gives back the plays that came of it. */
function judged(list: [number, ...Ev[]][], o: WorldOptions = { rules: 'ffa', players: 4 }) {
  const w = new World(1, o),
    found: Play[] = [],
    j = new Judge(w.players.length, p => found.push(p));
  for (const [t, ...events] of list) {
    w.time = t;
    j.saw(w, events);
  }
  j.finish(w.time + 9);
  const best = (p: number) => found.filter(f => f.by === p).at(-1);
  return { found, best, j, w };
}

describe('finding the best play', () => {
  it('puts several kills close together over as many far apart', () => {
    const { best } = judged([
      [10, kill(0, 1)],
      [30, kill(0, 2)],
      [50, kill(0, 3)],
      [80, kill(2, 1)],
      [82, kill(2, 3)],
    ]);
    expect(best(0)).toMatchObject({ kills: 1 });
    expect(best(2)).toMatchObject({ kills: 2, from: 80 - PLAY.before, to: 82 + PLAY.after });
    expect(best(2)!.worth).toBeGreaterThan(best(0)!.worth);
  });
  it('is not only about kills', () => {
    const { best } = judged(
      [
        [10, kill(0, 2)],
        [40, { t: 'flag', did: 'taken', team: 0, by: 2 }],
        [44, { t: 'flag', did: 'scored', team: 0, by: 2 }],
      ],
      { rules: 'flag', players: 4, teams: 2, arena: MAPS.sluice },
    );
    expect(best(2)).toMatchObject({ kills: 0, deeds: ['capture', 'steal'] });
    expect(best(2)!.worth).toBeGreaterThan(best(0)!.worth);
  });
  it('has something for whoever only did damage, and nothing for a scratch', () => {
    const hit = (from: number, dmg: number): Ev => ({
      t: 'hit',
      from,
      to: 3,
      dmg,
      head: false,
      pos: V,
      dir: V,
      clang: false,
    });
    const { best } = judged([
      [10, hit(0, 90)],
      [20, hit(1, 20)],
    ]);
    expect(best(0)).toMatchObject({ kills: 0, damage: 90 });
    expect(best(1)).toBeUndefined();
  });
  it('credits stopping a flag, and the last one standing who wins the round', () => {
    const flag = judged([[10, kill(0, 2), { t: 'flag', did: 'dropped', team: 0, by: 2 }]], {
      rules: 'flag',
      players: 4,
      teams: 2,
      arena: MAPS.sluice,
    });
    expect(flag.best(0)!.deeds).toContain('stop');

    const w = new World(1, { players: 4, teams: 2, arena: MAPS.causeway }),
      found: Play[] = [],
      j = new Judge(4, p => found.push(p));
    w.time = 20;
    w.players[1].alive = w.players[2].alive = false;
    j.saw(w, [kill(0, 2)]);
    w.time = 22;
    w.players[3].alive = false;
    j.saw(w, [kill(0, 3)]);
    j.finish(30);
    expect(found[0].deeds).toEqual(['clutch']);
  });
  it('never begins before they appeared, and not for killing yourself or a mate', () => {
    const { best } = judged([
      [10, { t: 'spawn', p: 0 }],
      [10.5, kill(0, 1)],
      [20, kill(3, 3)],
    ]);
    expect(best(0)!.from).toBe(10);
    expect(best(3)).toBeUndefined();
  });
  it('forgets whoever sat there before', () => {
    const { j, w, found } = judged([[10, kill(0, 1)]]);
    w.time = 20;
    j.saw(w, [kill(1, 2)]);
    j.forget(1, 20.5);
    j.finish(30);
    expect(found.some(f => f.by === 1)).toBe(false);
  });
});

describe('best moments of a whole match', () => {
  const rules: [string, WorldOptions][] = [
    ['ffa', { rules: 'ffa', players: 6, target: 8, arena: MAPS.crucible }],
    ['rounds', { players: 4, teams: 2, rounds: 2, arena: MAPS.causeway }],
    ['breakfloor', { players: 2, rounds: 2, arena: MAPS.breakfloor }],
    [
      'alloys by night',
      {
        rules: 'kills',
        players: 6,
        teams: 2,
        target: 10,
        alloys: true,
        nightfall: true,
        arena: MAPS.causeway,
      },
    ],
  ];
  for (const [name, o] of rules)
    it(`show what happened: ${name}`, { timeout: 60_000 }, () => {
      const w = new World(5, { ...o, time: 300 }),
        bots = w.players.map((_, i) => new Bot(i, SKILLS.hard, i + 1, [])),
        reel = new Reel(w),
        was: {
          t: number;
          at: { x: number; z: number }[];
          walls: number;
          alive: boolean[];
          builds: number[];
        }[] = [];
      let over = 0;
      while (!over || w.time < over + PLAY.after) {
        w.step(bots.map(b => b.update(w, DT)));
        reel.saw(w.events);
        for (const e of w.events) if (e.t === 'phase' && e.phase === 'matchOver') over = w.time;
        w.events = [];
        reel.step();
        was.push({
          t: w.time,
          at: w.players.map(p => ({ x: p.pos.x, z: p.pos.z })),
          walls: w.walls.length,
          alive: w.players.map(p => p.alive),
          builds: [...w.builds],
        });
        if (w.time > 900) throw new Error('never over');
      }
      const clips = JSON.parse(JSON.stringify(reel.finish().map(p => reel.clip(p.by)))) as Clip[];
      expect(clips.length).toBeGreaterThan(0);
      expect(clips.map(c => c.worth)).toEqual(clips.map(c => c.worth).sort((a, b) => b - a));
      expect(new Set(clips.map(c => c.by)).size).toBe(clips.length);
      for (const c of clips) {
        const film = develop(c, w),
          start = film.t;
        let kills = 0;
        while (!film.done) {
          for (const e of film.play(1 / 60)) if (e.t === 'death' && e.by === c.by && e.p !== c.by) kills++;
          const real = was[Math.round(film.t / DT) - 1];
          if (!real) break;
          const at = film.players()[c.by];
          // Between two pictures somebody can come back elsewhere.
          if (at.alive !== real.alive[c.by]) continue;
          expect(Math.hypot(at.pos.x - real.at[c.by].x, at.pos.z - real.at[c.by].z)).toBeLessThan(0.35);
          // A picture is up to four steps old.
          expect([0, 1, 2, 3, 4, 5].map(k => was[Math.round(film.t / DT) - 1 - k]?.builds)).toContainEqual(
            film.builds,
          );
          expect(Math.abs(film.scene(w, []).walls.length - real.walls)).toBeLessThan(3);
        }
        expect(kills).toBe(c.kills);
        expect(film.t - start).toBeLessThan(PLAY.span + PLAY.before + PLAY.after + 2.2);
      }
    });

  it('come from the server once, a second after the end, small enough to send', { timeout: 60_000 }, () => {
    const said: (Clip | null)[] = [];
    let others: About[] = [];
    let ended = 0;
    const h = new Host({
      match: 1,
      seed: 4,
      rules: { rules: 'kills', players: 8, teams: 2, target: 12, arena: MAPS.railyard },
      skill: 'hard',
      onEnd: () => (ended = h.tick),
      onPlays: (best, all) => {
        said.push(best);
        others = all;
      },
    });
    while (!h.done && h.tick < 120 * 600) h.step(h.tick * DT * 1000);
    expect(h.tick - ended).toBe(PLAY.after / DT);
    expect(said.length).toBe(1);
    expect(JSON.stringify(said[0]).length).toBeLessThan(120_000);
    expect(said[0]!.kills).toBeGreaterThan(0);
    expect(said[0]!.by).toBe(others[0].by);
    for (const p of others) expect(h.moment(p.by)).toMatchObject(p);
    expect(h.moment(99)).toBeNull();
  });
});
