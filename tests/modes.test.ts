import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS } from '../src/ai/bot';
import { navFor } from '../src/ai/nav';
import { DT, FLAG, POST, ROUND, ZONE } from '../src/sim/config';
import { toWatch } from '../src/render/onlooker';
import { generate } from '../src/sim/mapgen';
import { madeFor, MAPS } from '../src/sim/maps';
import { copy, v3 } from '../src/sim/math';
import { inView, postsOf, stands } from '../src/sim/posts';
import { emptyInput, standsOf, World, type WorldOptions } from '../src/sim/world';

const idle = (w: World) => w.step(w.players.map(p => ({ ...emptyInput(), yaw: p.yaw })));
const arena = generate(3, { players: 4, teams: 2 });
const start = (o: WorldOptions) => {
  const w = new World(1, { players: 4, teams: 2, arena, ...o });
  while (w.phase === 'countdown') idle(w);
  w.events = [];
  return w;
};
/** Puts one player down by another's hand. */
const down = (w: World, v: number, by: number) => {
  w.players[v].safe = 0;
  (w as unknown as { damage: (...a: unknown[]) => void }).damage(
    w.players[v],
    by,
    500,
    false,
    v3(),
    v3(0, 0, 1),
    0,
  );
};
const wait = (w: World, s: number) => {
  for (let t = 0; t < s; t += DT) idle(w);
};

describe('who you watch once you are out', () => {
  const three = generate(3, { players: 6, teams: 3 });
  it('is a teammate first, then anyone still in it, until they go down', () => {
    const w = start({ players: 6, teams: 3, arena: three });
    down(w, 0, 2);
    expect(toWatch(w, -1)?.id).toBe(1);
    down(w, 1, 2);
    expect(w.phase).toBe('live');
    expect(toWatch(w, 1)?.id).toBe(2);
    expect(toWatch(w, 4)?.id).toBe(4);
    down(w, 2, 4);
    expect(toWatch(w, 2)?.id).toBe(3);
  });
  it('goes round teammates only while there are any, and round everyone after', () => {
    const big = generate(3, { players: 9, teams: 3 }),
      w = start({ players: 9, teams: 3, arena: big });
    down(w, 0, 4);
    expect(w.teamOut(0)).toBe(false);
    expect(toWatch(w, 1, 1)?.id).toBe(2);
    expect(toWatch(w, 2, 1)?.id).toBe(1);
    expect(toWatch(w, 1, -1)?.id).toBe(2);
    for (const i of [1, 2]) down(w, i, 4);
    expect(w.teamOut(0)).toBe(true);
    const round = [3];
    while (round.length < 7) round.push(toWatch(w, round.at(-1)!, 1)!.id);
    expect(round).toEqual([3, 4, 5, 6, 7, 8, 3]);
    expect(toWatch(w, 3, -3)?.id).toBe(6);
  });
  it('is nobody else while a teammate is only waiting to come back', () => {
    const w = start({ rules: 'kills', lives: 2, respawn: 3, target: 50, players: 6, teams: 3, arena: three });
    for (const i of [0, 1]) down(w, i, 2);
    expect(toWatch(w, -1)).toBeUndefined();
  });
  it('is anyone once the whole team has used its only life', () => {
    const w = start({ rules: 'kills', lives: 1, respawn: 3, target: 50, players: 6, teams: 3, arena: three });
    for (const i of [0, 1]) down(w, i, 2);
    idle(w);
    expect(w.phase).toBe('live');
    expect(toWatch(w, -1)?.id).toBe(2);
  });
});

describe('team kills', () => {
  it('adds up the team, brings you back, and ends at the target', () => {
    const w = start({ rules: 'kills', target: 3, respawn: 3 });
    down(w, 2, 0);
    down(w, 3, 1);
    expect(w.points).toEqual([2, 0]);
    wait(w, 2.8);
    expect(w.players[2].alive).toBe(false);
    wait(w, 0.4);
    expect(w.players[2].alive && w.players[3].alive).toBe(true);
    down(w, 2, 1);
    idle(w);
    expect(w.phase).toBe('matchOver');
    expect(w.events.at(-1)).toMatchObject({ phase: 'matchOver', winner: 0 });
  });
  it('with limited lives, the last team with any left wins', () => {
    const w = start({ rules: 'kills', target: 99, lives: 2, respawn: 3 });
    for (const v of [0, 1]) down(w, v, 2);
    idle(w);
    expect(w.phase).toBe('live'); // both still have a life to come back with
    wait(w, 3.1);
    down(w, 0, 2);
    wait(w, 3.5);
    expect(w.outOf(0)).toBe(true);
    expect(w.phase).toBe('live');
    down(w, 1, 3);
    idle(w);
    expect(w.events.filter(e => e.t === 'phase').at(-1)).toMatchObject({ phase: 'matchOver', winner: 1 });
  });
  it('a team with no lives left can not win on the clock, however far ahead it was', () => {
    const w = start({
      rules: 'kills',
      lives: 1,
      target: 50,
      time: 5,
      players: 6,
      teams: 3,
      arena: generate(4, { players: 6, teams: 3 }),
    });
    w.points = [9, 2, 1];
    for (const i of [0, 1]) down(w, i, 2);
    wait(w, 5.5);
    expect(w.events.filter(e => e.t === 'phase').at(-1)).toMatchObject({ phase: 'matchOver', winner: 1 });
  });
  it('limited lives bring the night as they run out', () => {
    const w = start({ rules: 'kills', lives: 1, target: 50, time: 0, nightfall: true });
    wait(w, 1);
    expect(w.hour).toBeLessThan(0.01);
    down(w, 0, 2);
    wait(w, 12);
    expect(w.hour).toBeCloseTo(0.5, 2);
  });
});

describe('the point', () => {
  const put = (w: World, id: number, on: boolean) => {
    const c = w.zoneAt();
    w.players[id].pos = on ? v3(c.x + 0.8, 2.4, c.z + 1.4) : v3(c.x, 0, c.z + ZONE.radius + 6);
  };
  it('scores a second a second for one team alone, and nothing when both are in it', () => {
    const w = start({ rules: 'point', stay: 45 });
    wait(w, ZONE.first + 0.1);
    expect(w.zone!.open).toBe(true);
    const hold = (on: boolean[], s: number) => {
      for (let t = 0; t < s; t += DT) {
        on.forEach((o, i) => put(w, i, o));
        idle(w);
      }
    };
    hold([true, false, false, false], 2);
    expect(w.points[0]).toBeCloseTo(2, 1);
    hold([true, false, true, false], 2);
    expect(w.zone!.contested).toBe(true);
    expect(w.points[0]).toBeCloseTo(2, 1);
    hold([true, true, false, false], 1); // two of you are worth no more than one
    expect(w.points[0]).toBeCloseTo(3, 1);
    expect(w.points[1]).toBe(0);
  });
  it('with three teams goes to whoever has the most people on it', () => {
    const a = MAPS.quarry,
      w = new World(4, { rules: 'point', players: 6, teams: 3, target: 99, arena: a });
    wait(w, ROUND.countdown + ZONE.first + 0.2);
    const hold = (on: number[], s: number) => {
      const was = [...w.points];
      for (let t = 0; t < s; t += DT) {
        w.players.forEach((p, i) => {
          const c = w.zoneAt();
          p.pos = on.includes(i)
            ? v3(c.x + 1.6 + (i % 3) * 0.7, c.y, c.z - 2 + i * 0.7)
            : copy(a.spawns[i * 2].pos);
        });
        idle(w);
      }
      return w.points.map((p, i) => Math.round(p - was[i]));
    };
    expect(hold([0, 1, 2], 2)).toEqual([2, 0, 0]);
    expect(hold([0, 2], 2)).toEqual([2, 0, 0]); // still theirs until outnumbered
    expect(hold([0, 2, 3, 4], 2)).toEqual([0, 2, 0]);
    hold([], 0.1);
    expect(hold([0, 4], 2)).toEqual([0, 0, 0]);
    expect(w.zone!.contested).toBe(true);
  });
  it('moves on time and visits every spot', () => {
    const w = start({ rules: 'point', stay: 30, target: 999 }),
      n = arena.points!.length;
    wait(w, ZONE.first + 0.1);
    const seen = new Set<string>();
    for (let i = 0; i < n; i++) {
      seen.add(`${w.zoneAt().x},${w.zoneAt().z}`);
      wait(w, 30);
    }
    expect(seen.size).toBe(n);
  });
});

describe('domination', () => {
  const far = (w: World, i: number) => copy(w.arena.spawns[i].pos);
  /** Keeps these players on these points, and everyone else at their start, for so many seconds. */
  const hold = (w: World, on: Record<number, number>, s: number) => {
    for (let t = 0; t < s - DT / 2; t += DT) {
      w.players.forEach((p, i) => {
        const at = w.posts[on[i]]?.at;
        p.pos = at ? v3(at.x + 1.6 + i * 0.3, 4, at.z) : far(w, i);
      });
      idle(w);
    }
  };
  const begin = (o: WorldOptions = {}) =>
    start({ rules: 'domination', target: 999, arena: MAPS.causeway, ...o });

  it('a point is taken by being alone on it, stays yours when you leave, and scores all the while', () => {
    const w = begin();
    expect(w.posts.map(q => q.team)).toEqual([-1, -1, -1]);
    hold(w, { 0: 1 }, POST.take - 0.2);
    expect(w.posts[1]).toMatchObject({ team: -1, by: 0 });
    expect(w.points).toEqual([0, 0]);
    hold(w, { 0: 1 }, 0.3);
    expect(w.posts[1]).toMatchObject({ team: 0, by: -1, k: 0 });
    expect(w.events).toContainEqual({ t: 'post', i: 1, team: 0, from: -1, by: 0 });
    expect(w.stats[0].seized).toBe(1);
    const was = w.points[0];
    hold(w, {}, 3);
    expect(w.points[0] - was).toBeCloseTo(3, 1);
    expect(w.points[1]).toBe(0);
  });
  it('two take it faster than one, and two points score twice as fast', () => {
    const w = begin();
    hold(w, { 0: 0, 1: 0 }, POST.take / (1 + POST.more) + 0.05);
    expect(w.posts[0].team).toBe(0);
    hold(w, { 0: 1, 1: 1 }, POST.take / (1 + POST.more) + 0.05);
    const was = w.points[0];
    hold(w, {}, 2);
    expect(w.points[0] - was).toBeCloseTo(4, 1);
  });
  it('nothing moves while two teams are on it, and what was begun wears off once it is left', () => {
    const w = begin();
    hold(w, { 0: 1 }, 3);
    const { k } = w.posts[1];
    expect(k).toBeCloseTo(0.5, 1);
    hold(w, { 0: 1, 2: 1 }, 4);
    expect(w.posts[1]).toMatchObject({ contested: true, by: 0, team: -1 });
    expect(w.posts[1].k).toBeCloseTo(k, 2);
    hold(w, {}, 1);
    expect(w.posts[1].k).toBeLessThan(k);
    hold(w, {}, 4);
    expect(w.posts[1]).toMatchObject({ contested: false, by: -1, k: 0, team: -1 });
  });
  it('a point keeps scoring for its team until the other has all of it', () => {
    const w = begin();
    hold(w, { 0: 2 }, POST.take + 0.05);
    const was = w.points[0];
    hold(w, { 2: 2 }, POST.take - 0.2);
    expect(w.posts[2]).toMatchObject({ team: 0, by: 1 });
    expect(w.points[0] - was).toBeCloseTo(POST.take - 0.2, 1);
    hold(w, { 2: 2 }, 0.3);
    expect(w.posts[2].team).toBe(1);
    expect(w.events.at(-1)).toEqual({ t: 'post', i: 2, team: 1, from: 0, by: 2 });
  });
  it('ends at the target, and plays on while two teams are level there', () => {
    const w = begin({ target: 5 });
    Object.assign(w.posts[0], { team: 0 });
    Object.assign(w.posts[2], { team: 1 });
    hold(w, {}, 7);
    expect(w.phase).toBe('live');
    w.posts[1].team = 1;
    hold(w, {}, 0.1);
    expect(w.events.at(-1)).toMatchObject({ t: 'phase', phase: 'matchOver', winner: 1 });
  });
  for (const [players, teams] of [
    [4, 2],
    [6, 2],
    [10, 2],
    [9, 3],
    [8, 4],
    [20, 4],
  ])
    it(`${players} players, ${teams} teams: the points are apart, out of sight of each other, and as far for every team`, () => {
      const made = madeFor(players, teams);
      for (const a of [
        ...(made ? [MAPS[made]] : []),
        ...[1, 2, 3, 4, 5, 6, 7, 8].map(seed => generate(seed, { players, teams })),
      ]) {
        const p = postsOf(a, teams),
          nav = navFor(a);
        expect(p.length).toBe(teams === 2 ? 3 : 5);
        p.forEach((q, i) => {
          for (const r of p.slice(i + 1)) {
            expect(Math.hypot(q.x - r.x, q.z - r.z)).toBeGreaterThan(ZONE.radius * 2);
            // Whoever holds one point can't guard another from there.
            expect(inView(a, stands(a, q), stands(a, r))).toBeLessThan(0.3);
          }
          const to = nav.nodes[nav.nearestNode(q)],
            end = nav.findPath(a.spawns[0].pos, v3(to.x, to.y, to.z), []).at(-1)!;
          expect(Math.hypot(end.x - q.x, end.z - q.z)).toBeLessThan(ZONE.radius);
        });
        if (teams === 3) continue;
        const walks = Array.from({ length: teams }, (_, t) =>
          a.spawns
            .filter(s => s.team === t)
            .reduce((n, s) => n + p.reduce((m, q) => m + Math.hypot(s.pos.x - q.x, s.pos.z - q.z), 0), 0),
        );
        expect(Math.max(...walks) / Math.min(...walks)).toBeLessThan(1.02);
      }
      // Drawing nine maps and looking over each takes a while on a busy machine.
    }, 30_000);
});

describe('flags', () => {
  const flags = (o: WorldOptions = {}) => {
    const w = start({ rules: 'flag', target: 2, respawn: 3, arena: MAPS.sluice, ...o });
    w.pickups = [];
    return w;
  };
  const put = (w: World, id: number, at: { x: number; y: number; z: number }) =>
    (w.players[id].pos = copy(at));
  const away = v3(-25, 0, 0),
    said = (w: World) => w.events.flatMap(e => (e.t === 'flag' ? [`${e.did} ${e.team} ${e.by}`] : []));

  it('taken by touch, brought home for a point, and that is how a match is won', () => {
    const w = flags();
    for (const n of [1, 2]) {
      put(w, 0, w.flags[1].home);
      idle(w);
      expect(w.carried(0)).toBe(1);
      put(w, 0, away);
      idle(w);
      expect(w.flags[1].pos.x).toBeCloseTo(away.x, 1);
      put(w, 0, w.flags[0].home);
      idle(w);
      expect(w.points).toEqual([n, 0]);
      expect(w.flags[1]).toMatchObject({ by: -1, away: false, pos: w.flags[1].home });
    }
    expect(w.stats[0].captures).toBe(2);
    expect(said(w)).toEqual(['taken 1 0', 'scored 1 0', 'taken 1 0', 'scored 1 0']);
    idle(w);
    expect(w.phase).toBe('matchOver');
    expect(w.events.filter(e => e.t === 'phase').at(-1)).toMatchObject({ phase: 'matchOver', winner: 0 });
  });
  it('gives whoever comes back a moment in which they cannot be hurt, until they attack', () => {
    const w = flags();
    w.players[1].alive = false;
    w['back'][1] = 0;
    w.step(w.players.map(emptyInput), DT);
    expect(w.players[1].alive).toBe(true);
    expect(w.players[1].safe).toBeCloseTo(FLAG.safe, 1);
    w.step(
      w.players.map((_, i) => ({ ...emptyInput(), fire: i === 1 })),
      DT,
    );
    expect(w.players[1].safe).toBe(0);
  });
  it('counts only while your own flag is on its stand', () => {
    const w = flags();
    put(w, 0, w.flags[1].home);
    put(w, 2, w.flags[0].home);
    idle(w);
    expect([w.carried(0), w.carried(2)]).toEqual([1, 0]);
    put(w, 2, away);
    put(w, 0, w.flags[0].home);
    idle(w);
    expect(w.points).toEqual([0, 0]);
    // Whoever has yours goes down. Touching it where it fell brings it back, and then yours counts at once.
    down(w, 2, 1);
    expect(w.flags[0]).toMatchObject({ by: -1, away: true });
    put(w, 1, w.flags[0].pos);
    idle(w);
    expect(w.points).toEqual([1, 0]);
    expect(w.stats[1].returns).toBe(1);
  });
  it('a dropped flag can be picked up by the other side, or goes back by itself', () => {
    const w = flags();
    put(w, 0, w.flags[1].home);
    idle(w);
    put(w, 0, v3(away.x, 3, away.z));
    down(w, 0, 2);
    expect(w.flags[1].pos.y).toBeCloseTo(0, 2);
    put(w, 1, w.flags[1].pos);
    idle(w);
    expect(w.carried(1)).toBe(1);
    down(w, 1, 2);
    wait(w, FLAG.back - 0.2);
    expect(w.flags[1].away).toBe(true);
    wait(w, 0.4);
    expect(w.flags[1].away).toBe(false);
    expect(said(w).at(-1)).toBe('back 1 -1');
  });
  it('one at a time, and kills are not points', () => {
    const w = flags({ players: 6, teams: 3, arena: MAPS.trivet });
    put(w, 0, w.flags[1].home);
    idle(w);
    put(w, 0, w.flags[2].home);
    idle(w);
    expect(w.carried(0)).toBe(1);
    expect(w.flags[2].by).toBe(-1);
    down(w, 3, 0);
    expect(w.points).toEqual([0, 0, 0]);
  });
  it('every lobby has a map, and every team as far to go as the others', () => {
    const used = new Set<string>();
    for (const teams of [2, 3, 4])
      for (const size of [2, 3, 4, 5]) {
        const id = madeFor(teams * size, teams, true)!,
          a = MAPS[id],
          far = a.flags!.map(f => a.flags!.map(g => Math.hypot(f.x - g.x, f.z - g.z)).sort((m, n) => m - n));
        used.add(id);
        expect(a.flags!.length).toBe(teams);
        for (const list of far) list.forEach((d, i) => expect(d).toBeCloseTo(far[0][i], 3));
        for (let t = 0; t < teams; t++) {
          const own = a.spawns.filter(s => s.team === t);
          expect(own.length).toBeGreaterThanOrEqual(size);
          // Each starts by its own flag.
          for (const s of own)
            expect(a.flags!.map(f => Math.hypot(f.x - s.pos.x, f.z - s.pos.z)).sort((m, n) => m - n)[0]).toBe(
              Math.hypot(a.flags![t].x - s.pos.x, a.flags![t].z - s.pos.z),
            );
        }
      }
    expect(used.size).toBe(6);
  });
  it('maps made on the spot get stands that can be walked to', { timeout: 60000 }, () => {
    for (const [players, teams] of [
      [4, 2],
      [10, 2],
      [9, 3],
      [15, 3],
      [20, 4],
    ])
      for (const seed of [2, 8, 21]) {
        const a = generate(seed, { players, teams }),
          nav = navFor(a),
          at = standsOf(a, teams);
        for (const q of at) {
          const end = nav.findPath(a.spawns[0].pos, q, []).at(-1)!;
          expect(Math.hypot(end.x - q.x, end.z - q.z)).toBeLessThan(FLAG.reach - 0.3);
        }
      }
  });
});

describe('maps for teams', () => {
  for (const [players, teams] of [
    [4, 2],
    [6, 2],
    [10, 2],
    [9, 3],
    [8, 4],
    [20, 4],
  ])
    it(`${players} players, ${teams} teams: points are apart, reachable and fair`, () => {
      for (const seed of [2, 8]) {
        const a = generate(seed, { players, teams }),
          nav = navFor(a),
          p = a.points!;
        expect(p.length).toBeGreaterThanOrEqual(3);
        expect(a.open!.length).toBeGreaterThan(players);
        p.forEach((q, i) => {
          for (const r of p.slice(i + 1))
            expect(Math.hypot(q.x - r.x, q.z - r.z)).toBeGreaterThan(ZONE.radius * 2);
          const to = nav.nodes[nav.nearestNode(q)];
          expect(Math.hypot(to.x - q.x, to.z - q.z)).toBeLessThan(ZONE.radius);
          for (const s of a.spawns.filter((_, k) => k % (players / teams) === 0)) {
            const end = nav.findPath(s.pos, v3(to.x, to.y, to.z), []).at(-1)!;
            expect(Math.hypot(end.x - q.x, end.z - q.z)).toBeLessThan(ZONE.radius);
          }
        });
        // Over a full round every team walks about as far.
        if (teams === 3) continue;
        const walk = Array.from({ length: teams }, (_, t) => {
          const s = a.spawns.filter(q => q.team === t);
          return p.reduce(
            (n, q) => n + s.reduce((m, r) => m + Math.hypot(r.pos.x - q.x, r.pos.z - q.z), 0) / s.length,
            0,
          );
        });
        expect(Math.max(...walk) / Math.min(...walk)).toBeLessThan(1.02);
      }
    });
});

describe('bots', () => {
  for (const [rules, players, teams] of [
    ['kills', 6, 2],
    ['kills', 12, 4],
    ['point', 4, 2],
    ['point', 6, 2],
    ['point', 9, 3],
    ['point', 20, 4],
    ['domination', 4, 2],
    ['domination', 10, 2],
    ['domination', 9, 3],
    ['domination', 20, 4],
    ['flag', 4, 2],
    ['flag', 10, 2],
    ['flag', 9, 3],
    ['flag', 20, 4],
  ] as const)
    it(`finish a ${rules} match, ${players} players in ${teams} teams`, { timeout: 120000 }, () => {
      const w = new World(4, { rules, players, teams, time: 0, arena: generate(12, { players, teams }) }),
        bots: Bot[] = [],
        styles = dealStyles(players, 4);
      w.players.forEach((_, i) => bots.push(new Bot(i, SKILLS.normal, i + 1, bots, styles[i])));
      let held = 0,
        fought = 0,
        open = 0,
        taken = 0,
        quick = 0;
      const born = w.players.map(() => 0);
      while (w.phase !== 'matchOver' && w.time < 900) {
        w.step(bots.map(b => b.update(w, DT)));
        if (w.zone?.open) {
          open++;
          held += +(w.zone.team >= 0);
          fought += +w.zone.contested;
        }
        for (const e of w.events) {
          if (e.t === 'post') taken++;
          if (e.t === 'spawn') born[e.p] = w.time;
          if (e.t === 'death' && w.time - born[e.p] < 3) quick++;
        }
        w.events = [];
      }
      const kills = w.kills.reduce((a, b) => a + b);
      console.log(
        `${rules} ${players}/${teams}: ${w.time.toFixed(0)}s, points ${w.points.map(Math.round)}, kills ${kills}, gone within 3s ${quick}, held ${((held / open) * 100).toFixed(0)}%, fought over ${((fought / open) * 100).toFixed(0)}%, next ${w.arena.points!.length} spots`,
      );
      expect(w.phase).toBe('matchOver');
      expect(quick).toBeLessThan(kills * 0.12);
      if (rules === 'domination') expect(taken).toBeGreaterThan(w.posts.length);
      if (rules === 'point') expect((held + fought) / open).toBeGreaterThan(0.5);
    });
});

it(
  'the same seed on the same map plays out the same, whatever was played on it before',
  { timeout: 60000 },
  () => {
    const play = () => {
      const w = new World(9, { rules: 'point', players: 4, teams: 2, arena }),
        bots: Bot[] = [];
      w.players.forEach((_, i) => bots.push(new Bot(i, SKILLS.hard, i + 1, bots)));
      for (let t = 0; t < 40; t += DT) {
        w.step(bots.map(b => b.update(w, DT)));
        w.events = [];
      }
      return JSON.stringify([w.players.map(p => [p.pos, p.hp, p.lead]), w.kills, w.points]);
    };
    const map = JSON.stringify(arena),
      first = play();
    expect(play()).toBe(first);
    expect(JSON.stringify(arena)).toBe(map);
  },
);
