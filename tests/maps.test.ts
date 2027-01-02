import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS } from '../src/ai/bot';
import { giveNav, navFor, type NavGrid, navGrid } from '../src/ai/nav';
import { type Arena, FOUNDRY, isDeep, isFree, liveBoxes, mk, raycast } from '../src/sim/arena';
import { DT, HZ } from '../src/sim/config';
import { generate, measure } from '../src/sim/mapgen';
import { madeFor, type MapId, MAPS } from '../src/sim/maps';
import { CHOICES } from '../src/settings';
import { dist, norm, rng, sub, v3 } from '../src/sim/math';
import { emptyInput, World } from '../src/sim/world';

const LOBBIES = [
  { players: 2, teams: 2 },
  { players: 4, teams: 2 },
  { players: 6, teams: 2 },
  { players: 8, teams: 2 },
  { players: 10, teams: 2 },
  { players: 6, teams: 3 },
  { players: 15, teams: 3 },
  { players: 8, teams: 4 },
  { players: 20, teams: 4 },
  { players: 4, teams: 0 },
  { players: 6, teams: 0 },
  { players: 8, teams: 0 },
  { players: 10, teams: 0 },
];
const show = (a: Arena) => {
  const m = measure(a);
  return `${(a.half * 2).toFixed(0)} m, open ${m.open.toFixed(2)}, reach ${m.reach.toFixed(3)}, sight ${m.sight.toFixed(1)}, long ${m.long.toFixed(3)}, ${a.boxes.length} boxes, ${a.scrap.length} scrap, ${a.spawns.length} spawns`;
};

/** A box as numbers that are the same for the same box however it was made, after turning the map by `by`. */
const shape = (b: Arena['boxes'][0], by = 0) => {
  const t = b.turn ?? {
      x: (b.min.x + b.max.x) / 2,
      z: (b.min.z + b.max.z) / 2,
      hx: (b.max.x - b.min.x) / 2,
      hz: (b.max.z - b.min.z) / 2,
      c: 1,
      s: 0,
    },
    wide = t.hx >= t.hz,
    // Which way its long side runs, as an angle with no front or back. A square one has none either way.
    way = (Math.atan2(t.s, t.c) + (wide ? 0 : Math.PI / 2) + by) * (Math.abs(t.hx - t.hz) < 0.01 ? 4 : 2);
  return [
    t.x * Math.cos(by) + t.z * Math.sin(by),
    t.z * Math.cos(by) - t.x * Math.sin(by),
    b.min.y,
    b.max.y,
    Math.max(t.hx, t.hz),
    Math.min(t.hx, t.hz),
    Math.cos(way),
    Math.sin(way),
  ];
};

/** Floor cut off from the first start, as bots see it: a gap too tight to walk out of. */
function cutOff(a: Arena, g: NavGrid) {
  const n = g.spots.length / 3,
    seen = new Uint8Array(n),
    todo = [navFor(a).nearestNode(a.spawns[0].pos)];
  seen[todo[0]] = 1;
  while (todo.length) {
    const i = todo.pop()!;
    for (let l = g.from[i]; l < g.from[i + 1]; l++)
      if (!seen[g.to[l]]) {
        seen[g.to[l]] = 1;
        todo.push(g.to[l]);
      }
  }
  let lost = 0;
  for (let i = 0; i < n; i++) if (!seen[i] && g.spots[i * 3 + 1] < 0.1) lost++;
  return lost;
}

describe('generated maps', () => {
  it('prints how they compare to the hand-made arena', () => {
    console.log('foundry:', show(FOUNDRY));
  });
  for (const o of LOBBIES)
    it(
      `${o.players} players, ${o.teams ? `${o.teams} teams` : 'free-for-all'}: fair, connected and playable`,
      { timeout: 30000 },
      () => {
        for (let seed = 1; seed <= 4; seed++) {
          const t0 = performance.now(),
            a = generate(seed, o),
            ms = performance.now() - t0,
            t1 = performance.now(),
            grid = navGrid(a);
          giveNav(a, grid);
          const nav = navFor(a);
          if (seed === 1)
            console.log(
              o.players,
              o.teams,
              show(a),
              `gen ${ms.toFixed(0)} ms, nav ${(performance.now() - t1).toFixed(0)} ms`,
            );
          const m = measure(a);
          expect(m.reach).toBeGreaterThan(0.985);
          expect(m.long).toBeLessThan(0.12);
          // Every start and every pile of lead is on clear ground and can be walked to.
          const from = a.spawns[0].pos;
          for (const p of [...a.spawns.map(s => s.pos), ...a.scrap]) {
            expect(isFree(a.boxes, p.x, p.y + 0.02, p.z, 0.32, 1.78)).toBe(true);
            if (dist(p, from) > 0.5) expect(nav.findPath(from, p, []).length).toBeGreaterThan(0);
          }
          // Rotating the map gives the same map.
          const lap = o.teams === 2 ? Math.PI : Math.PI / 2,
            all = a.boxes.map(b => shape(b));
          for (const b of a.boxes) {
            if (b.kind === 'bound' || b.kind === 'floor') continue;
            const to = shape(b, lap);
            expect(
              all.some(q => q.every((v, i) => Math.abs(v - to[i]) < 0.02)),
              to.map(v => v.toFixed(1)).join(),
            ).toBe(true);
          }
          expect(cutOff(a, grid)).toBe(0);
          if (o.teams)
            for (const s of a.spawns)
              for (const q of a.spawns) {
                if (q.team <= s.team) continue;
                const e = v3(s.pos.x, 1.6, s.pos.z),
                  f = v3(q.pos.x, 1.6, q.pos.z);
                expect(raycast(a.boxes, e, norm(sub(f, e)), dist(e, f))).not.toBeNull();
              }
          else expect(a.spawns.length).toBeGreaterThanOrEqual(o.players * 2);
        }
      },
    );
  it('have walls on the diagonal as well as square ones', () => {
    for (let seed = 1; seed <= 4; seed++) {
      const blocks = generate(seed, { players: 8, teams: 2 }).boxes.filter(b => b.kind === 'block'),
        askew = blocks.filter(b => b.turn).length;
      expect(askew).toBeGreaterThan(0);
      expect(askew).toBeLessThan(blocks.length);
    }
  });
});

describe('hand-made maps', () => {
  const LAPS: Partial<Record<MapId, 2 | 3 | 4>> = {
    foundry: 2,
    anvil: 2,
    crucible: 4,
    smelter: 4,
    causeway: 2,
    railyard: 2,
    quarry: 4,
    sluice: 2,
    drydock: 2,
    trivet: 3,
    trefoil: 3,
    bastion: 4,
    citadel: 4,
  };
  // Floors that break have tests of their own.
  for (const id of (Object.keys(MAPS) as MapId[]).filter(id => !isDeep(MAPS[id])))
    it(`${id}: fair, open and every place can be walked to`, () => {
      const a = MAPS[id],
        m = measure(a),
        nav = navFor(a);
      console.log(id, show(a));
      expect(m.reach).toBeGreaterThan(0.995);
      // A hexagon fills only 65% of the square it is measured in.
      expect(m.open).toBeGreaterThan(LAPS[id] === 3 ? 0.8 * 0.6495 : 0.8);
      expect(m.long).toBeLessThan(0.13);
      const spots = [...a.spawns, ...(a.open ?? [])].map(s => s.pos),
        from = spots[0];
      for (const p of [...spots, ...a.scrap, ...(a.flags ?? [])]) {
        expect(isFree(a.boxes, p.x, p.y + 0.02, p.z, 0.32, 1.78), `${p.x},${p.y},${p.z}`).toBe(true);
        // Something to stand on, not a drop.
        expect(isFree(a.boxes, p.x, p.y - 0.1, p.z, 0.05, 0.05), `${p.x},${p.y},${p.z}`).toBe(false);
        if (dist(p, from) > 0.5)
          expect(nav.findPath(from, p, []).length, `${p.x},${p.y},${p.z}`).toBeGreaterThan(0);
      }
      // The point may have cover in its middle, but there is room around it.
      for (const c of a.points ?? []) {
        let room = 0;
        for (let k = 0; k < 24; k++) {
          const q = v3(c.x + Math.cos(k) * (1 + (k % 3)), c.y, c.z + Math.sin(k) * (1 + (k % 3)));
          if (isFree(a.boxes, q.x, q.y + 0.02, q.z, 0.32, 1.78)) room++;
        }
        expect(room, `${c.x},${c.z}`).toBeGreaterThan(11);
      }
      // Turning the map by one lap gives the same map.
      const lap = (Math.PI * 2) / LAPS[id]!;
      const all = a.boxes.map(b => shape(b));
      for (const b of a.boxes) {
        if (b.kind === 'bound' || b.kind === 'floor') continue;
        const to = shape(b, lap);
        expect(
          all.some(q => q.every((v, i) => Math.abs(v - to[i]) < 0.02)),
          to.map(v => v.toFixed(1)).join(),
        ).toBe(true);
      }
      for (const s of a.spawns)
        for (const q of a.spawns) {
          if (s.team < 0 || q.team <= s.team) continue;
          const e = v3(s.pos.x, 1.6, s.pos.z),
            f = v3(q.pos.x, 1.6, q.pos.z);
          expect(raycast(a.boxes, e, norm(sub(f, e)), dist(e, f))).not.toBeNull();
        }
    });
  // Somebody waiting at the other side's stand must never have every way back in covered.
  for (const id of ['sluice', 'drydock', 'trivet', 'trefoil', 'bastion', 'citadel'] as const)
    it(`${id}: nobody can watch every place a team comes back at`, () => {
      const a = MAPS[id],
        flag = a.flags![0],
        own = a
          .open!.filter((_, i) => i % a.flags!.length === 0)
          .map(s => v3(s.pos.x, s.pos.y + 1.5, s.pos.z));
      const safe: number[] = [];
      for (let x = 1 - a.half; x < a.half; x += 1.5)
        for (let z = 1 - a.half; z < a.half; z += 1.5) {
          const eye = v3(x, 1.5, z);
          if (dist(eye, flag) > 32 || !isFree(a.boxes, x, 0.05, z, 0.3, 1.7)) continue;
          safe.push(
            own.reduce(
              (m, s, i) =>
                dist(eye, s) > 12 && raycast(a.boxes, eye, norm(sub(s, eye)), dist(eye, s))
                  ? m | (1 << i)
                  : m,
              0,
            ),
          );
        }
      expect(Math.min(...safe)).toBeGreaterThan(0);
      let none = 0,
        pairs = 0;
      for (let i = 0; i < safe.length; i++)
        for (let j = i; j < safe.length; j += 3) {
          pairs++;
          if (!(safe[i] & safe[j])) none++;
        }
      // Two of them together manage it from few places.
      expect(none / pairs).toBeLessThan(0.1);
    });
  it('every lobby gets a map with enough starts for it', () => {
    for (const ffa of CHOICES.ffa) {
      const a = MAPS[madeFor(ffa, 0)!];
      expect(a.spawns.length).toBeGreaterThanOrEqual(ffa * 2);
    }
    for (const teams of CHOICES.teams)
      for (const size of CHOICES.team) {
        const id = madeFor(teams * size, teams);
        if (!id) continue;
        for (let t = 0; t < teams; t++)
          expect(MAPS[id].spawns.filter(s => s.team === t).length).toBeGreaterThanOrEqual(size);
      }
  });
});

describe('bot matches', () => {
  for (const o of LOBBIES.slice(1))
    it(
      `${o.players} players, ${o.teams ? `${o.teams} teams` : 'free-for-all'} play to the end`,
      { timeout: 240000 },
      () => {
        // First to three wins among four teams can take nine rounds, each about two minutes with 20 players.
        const most = HZ * 60 * (o.players === 20 ? 25 : 15);
        const w = new World(5, {
          rules: o.teams ? 'rounds' : 'ffa',
          players: o.players,
          teams: o.teams || 2,
          rounds: o.teams > 2 ? 3 : 4,
          arena: generate(11, o),
        });
        const bots: Bot[] = [];
        const styles = dealStyles(o.players, 5);
        for (let i = 0; i < o.players; i++) bots.push(new Bot(i, SKILLS.normal, i + 1, bots, styles[i]));
        const born = w.players.map(() => 0),
          first: number[] = [],
          met = w.players.map(() => false);
        let t = 0,
          kills = 0,
          quick = 0,
          worst = 0,
          still = 0,
          moving = 0;
        const t0 = performance.now();
        while (w.phase !== 'matchOver' && t < most) {
          w.step(bots.map(b => b.update(w, DT)));
          for (const e of w.events) {
            if (e.t === 'spawn' || (e.t === 'phase' && e.phase === 'live'))
              for (const i of e.t === 'spawn' ? [e.p] : w.players.map(p => p.id)) {
                born[i] = w.time;
                met[i] = false;
              }
            if (e.t === 'hit')
              for (const i of [e.from, e.to])
                if (!met[i]) {
                  met[i] = true;
                  first.push(w.time - born[i]);
                }
            if (e.t === 'death') {
              kills++;
              if (w.time - born[e.p] < 3) quick++;
            }
          }
          w.events.length = 0;
          for (const p of w.players) {
            if (!p.alive || w.phase !== 'live') continue;
            moving++;
            if (Math.hypot(p.vel.x, p.vel.z) < 0.3 && !p.healing && !p.mantle) still++;
            if (!p.mantle && t % 12 === 0)
              expect(isFree(w.boxes, p.pos.x, p.pos.y + 0.01, p.pos.z, 0.3, p.height - 0.02)).toBe(true);
          }
          worst = Math.max(worst, w.slugs.length);
          t++;
        }
        first.sort((a, b) => a - b);
        console.log(
          `${o.players} ${o.teams ? 'teams' : 'ffa'}: ${w.time.toFixed(0)}s, score ${o.teams ? w.wins : w.kills}, a kill every ${(w.time / kills).toFixed(1)}s, first contact ${first[first.length >> 1].toFixed(1)}s, died within 3s of spawning ${quick}, still ${((still / moving) * 100).toFixed(0)}%, ${((performance.now() - t0) / t).toFixed(3)} ms a step`,
        );
        expect(w.phase).toBe('matchOver');
        expect(quick / kills).toBeLessThan(0.1);
      },
    );
});

describe('a wall over a pile of lead', () => {
  it('does not leave bots waiting beside it', () => {
    const w = new World(3, { rules: 'practice' }),
      bot = new Bot(0, SKILLS.normal, 5, []),
      me = w.players[0],
      pile = FOUNDRY.scrap[4];
    w.players[1].alive = false;
    w.walls.push({
      id: 900,
      owner: 1,
      box: { ...mk('wall', pile.x, 0, pile.z, 3, 1.9, 3), wallId: 900 },
      hp: 1e9,
      full: 1e9,
      yaw: 0,
      born: 0,
      mined: 0,
    });
    w.boxes = liveBoxes(
      FOUNDRY,
      w.walls.map(q => q.box),
    );
    me.pos = v3(pile.x - 3, 0, pile.z);
    me.infiniteLead = false;
    let moved = 0;
    for (let t = 0; t < HZ * 12; t++) {
      me.lead = 20;
      w.players[1].alive = false;
      w.step([bot.update(w, DT), emptyInput()]);
      moved = Math.max(moved, dist(me.pos, pile));
    }
    expect(moved).toBeGreaterThan(8);
  });
});

describe('the collision grid', () => {
  it('answers exactly like checking every box', () => {
    const a = generate(11, { players: 8, teams: 2 }),
      wall = mk('block', -2, 0, 2, 2, 2, 0.3),
      fast = liveBoxes(a, [wall]),
      slow = [...a.boxes, wall],
      rnd = rng(4);
    for (let i = 0; i < 4000; i++) {
      const at = () => (rnd() - 0.5) * a.half * 1.96;
      const o = v3(at(), rnd() * 5, at()),
        d = norm(v3(rnd() - 0.5, (rnd() - 0.5) * 0.5, rnd() - 0.5));
      expect(raycast(fast, o, d, 120)?.t).toBe(raycast(slow, o, d, 120)?.t);
      expect(isFree(fast, o.x, o.y, o.z, 0.3, 1.7)).toBe(isFree(slow, o.x, o.y, o.z, 0.3, 1.7));
    }
  });
});

describe('three teams', () => {
  it('start equally far from each other, and take turns with each start', () => {
    const arena = generate(3, { players: 9, teams: 3 });
    const mid = [0, 1, 2].map(t => arena.spawns.filter(s => s.team === t)[1].pos);
    const gaps = [dist(mid[0], mid[1]), dist(mid[1], mid[2]), dist(mid[2], mid[0])];
    for (const g of gaps) expect(g).toBeCloseTo(gaps[0], 3);
    const w = new World(1, { players: 9, teams: 3, arena });
    const at = () =>
      w.players.filter((_, i) => i % 3 === 1).map(p => mid.findIndex(m => dist(m, p.pos) < 0.1));
    const seen = [at()];
    const bots: Bot[] = [];
    for (let i = 0; i < 9; i++) bots.push(new Bot(i, SKILLS.hard, i, bots));
    while (seen.length < 3 && w.time < 600) {
      const r = w.round;
      w.step(bots.map(b => b.update(w, DT)));
      if (w.round !== r) seen.push(at());
    }
    for (const t of [0, 1, 2]) expect(new Set(seen.map(s => s[t])).size).toBe(3);
  }, 60000);
});
