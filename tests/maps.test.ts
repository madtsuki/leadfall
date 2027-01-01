import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS } from '../src/ai/bot';
import { navFor } from '../src/ai/nav';
import { type Arena, FOUNDRY, isFree, liveBoxes, mk, raycast } from '../src/sim/arena';
import { DT, HZ } from '../src/sim/config';
import { generate, measure } from '../src/sim/mapgen';
import { dist, norm, rng, sub, v3 } from '../src/sim/math';
import { World } from '../src/sim/world';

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

describe('generated maps', () => {
  it('prints how they compare to the hand-made arena', () => {
    console.log('foundry:', show(FOUNDRY));
  });
  for (const o of LOBBIES)
    it(`${o.players} players, ${o.teams ? `${o.teams} teams` : 'free-for-all'}: fair, connected and playable`, () => {
      for (let seed = 1; seed <= 4; seed++) {
        const t0 = performance.now(),
          a = generate(seed, o),
          ms = performance.now() - t0,
          t1 = performance.now(),
          nav = navFor(a);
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
        const key = (b: Arena['boxes'][0], turned: boolean) =>
          (turned
            ? o.teams === 2
              ? [-b.max.x, b.min.y, -b.max.z, -b.min.x, b.max.y, -b.min.z]
              : [-b.max.z, b.min.y, b.min.x, -b.min.z, b.max.y, b.max.x]
            : [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z]
          )
            .map(v => (Math.round(v * 100) / 100 + 0).toFixed(2))
            .join();
        const all = new Set(a.boxes.map(b => key(b, false)));
        for (const b of a.boxes) if (b.kind !== 'bound') expect(all.has(key(b, true))).toBe(true);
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
    });
});

describe('bot matches', () => {
  for (const o of LOBBIES.slice(1))
    it(
      `${o.players} players, ${o.teams ? `${o.teams} teams` : 'free-for-all'} play to the end`,
      { timeout: 120000 },
      () => {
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
        while (w.phase !== 'matchOver' && t < HZ * 900) {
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
