import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS } from '../src/ai/bot';
import { tileNavFor } from '../src/ai/tileNav';
import { isDeep, isFree, raycast, tileId } from '../src/sim/arena';
import { CRUMBLE, DT, HZ, LEAD, TILE } from '../src/sim/config';
import { breakfloorFor, type MapId, MAPS } from '../src/sim/maps';
import { dist, norm, sub, v3 } from '../src/sim/math';
import { emptyInput, type Ev, type Input, World } from '../src/sim/world';
import { matchOptions, mapOf, matchRules } from '../src/net/protocol';
import { CHOICES, load } from '../src/settings';
import { Lab, type Weather } from './netlab';

const IDS = (Object.keys(MAPS) as MapId[]).filter(id => isDeep(MAPS[id]));
const duel = (seed = 1, rounds = 4) =>
  new World(seed, { rules: 'rounds', players: 2, rounds, arena: MAPS.breakfloor });
const idle = (w: World): Input[] => w.players.map(p => ({ ...emptyInput(), yaw: p.yaw }));
const run = (w: World, seconds: number, inputs = idle) => {
  const out: Ev[] = [];
  for (let i = 0; i < seconds * HZ; i++) {
    w.step(inputs(w));
    out.push(...w.events.splice(0));
  }
  return out;
};
const live = (w: World) => {
  while (w.phase === 'countdown') w.step(idle(w));
  w.events = [];
  return w;
};
/** The topmost tile under a place. */
const under = (w: World, p: { x: number; z: number }) => {
  let best = -1;
  w.arena.tiles!.forEach((b, i) => {
    if (w.tiles![i] && p.x > b.min.x && p.x < b.max.x && p.z > b.min.z && p.z < b.max.z)
      if (best < 0 || b.max.y > w.arena.tiles![best].max.y) best = i;
  });
  return best;
};
/** Player 0 stands by and shoots straight at a spot until it gives way. */
const shootAt = (w: World, at: { x: number; y: number; z: number }, tile: number) => {
  const out: Ev[] = [];
  for (let t = 0; w.tiles![tile] && t < HZ * 10; t++) {
    const me = w.players[0],
      o = w.shotOrigin(me),
      d = norm(sub(at, o)),
      list = idle(w);
    list[0] = {
      ...list[0],
      yaw: Math.atan2(-d.x, -d.z),
      pitch: Math.asin(d.y),
      aim: v3(at.x, at.y, at.z),
      fire: t % 2 === 0,
      ads: true,
    };
    w.step(list);
    out.push(...w.events.splice(0));
  }
  return out;
};

describe('breakfloor maps', () => {
  for (const id of IDS)
    it(`${id}: fair, and nobody starts in sight of an enemy`, () => {
      const a = MAPS[id];
      for (const s of a.spawns) {
        const p = s.pos;
        expect(isFree(a.boxes, p.x, p.y + 0.02, p.z, 0.32, 1.78), `${p.x},${p.z}`).toBe(true);
        expect(isFree(a.boxes, p.x, p.y - 0.1, p.z, 0.05, 0.05)).toBe(false);
        for (const q of a.spawns) {
          if (q.team <= s.team) continue;
          const e = v3(p.x, p.y + 1.6, p.z),
            f = v3(q.pos.x, q.pos.y + 1.6, q.pos.z);
          expect(
            raycast(a.boxes, e, norm(sub(f, e)), dist(e, f)),
            `${p.x},${p.z} ${q.pos.x},${q.pos.z}`,
          ).not.toBeNull();
        }
      }
      const key = (n: number[]) => n.map(v => (v + 0).toFixed(2)).join(),
        all = new Set(a.boxes.map(b => key([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z])));
      for (const b of a.boxes)
        if (b.kind !== 'bound')
          expect(all.has(key([-b.max.x, b.min.y, -b.max.z, -b.min.x, b.max.y, -b.min.z]))).toBe(true);
      a.tiles!.forEach((b, i) => expect(b.wallId).toBe(tileId(i)));
    });

  for (const id of IDS)
    it(`${id}: the only way to an enemy is under the steel`, () => {
      const a = MAPS[id],
        w = new World(1, { rules: 'rounds', players: 2, arena: a }),
        nav = tileNavFor(w),
        cross = id === 'breakfloorAll' || id === 'breakfloorFour';
      for (const p of a.spawns)
        for (const q of a.spawns) {
          const part = (s: typeof p) => (cross ? [s.pos.x > 0, s.pos.z > 0] : [s.pos.z > 0]).join();
          if (part(p) === part(q)) continue;
          const path = nav.findPath(p.pos, q.pos, []);
          expect(path.length).toBeGreaterThan(0);
          const low = Math.min(...path.map(n => n.y));
          expect(low).toBeCloseTo(p.pos.y - TILE.tall * 3);
          expect(path.some((n, i) => i > 0 && nav.blocking(path[i - 1], n))).toBe(true);
        }
      // Far above anything you can climb or blast yourself up to, and the sky is the only way round.
      const steel = a.boxes.filter(b => b.kind === 'block' && b.min.y > 1);
      expect(steel.length).toBeGreaterThan(0);
      for (const b of steel) expect(b.max.y).toBeGreaterThan(a.spawns[0].pos.y + 8.5);
    });

  it('has enough starts for every lobby, in every mode, played in rounds', () => {
    const base = matchOptions(load(null, false));
    for (const mode of CHOICES.mode)
      for (const ffa of CHOICES.ffa)
        for (const teams of CHOICES.teams)
          for (const team of CHOICES.team)
            for (const goal of CHOICES.goal) {
              const s = {
                  ...base,
                  mode,
                  ffa,
                  teams,
                  team,
                  goal,
                  map: 'breakfloor',
                  field: 'breakfloor',
                } as const,
                r = matchRules(s),
                id = mapOf(s)!;
              expect(r.rules.rules).toBe('rounds');
              expect(id).toBe(breakfloorFor(r.players, mode === 'ffa' ? 0 : r.teams));
              const w = new World(1, { ...r.rules, arena: MAPS[id] });
              expect(w.players.length).toBe(r.players);
              for (const p of w.players) expect(p.pos).toBeDefined();
            }
  });
});

describe('floor that breaks', () => {
  it('takes four pistol shots, and gives back its lead and what was shot into it', () => {
    const w = live(duel()),
      me = w.players[0],
      at = v3(me.pos.x, me.pos.y, me.pos.z - 4),
      tile = under(w, at),
      events = shootAt(w, at, tile);
    expect(events.filter(e => e.t === 'shot').length).toBe(4);
    expect(events.some(e => e.t === 'tile' && e.id === tile)).toBe(true);
    expect(w.pickups.reduce((n, q) => n + q.value, 0)).toBeCloseTo(LEAD.tile);
    const before = me.lead;
    me.weapon = 'smg';
    me.owned.add('smg');
    const next = under(w, v3(at.x + TILE.size, 0, at.z)),
      shots = shootAt(w, v3(at.x + TILE.size, at.y, at.z), next).filter(e => e.t === 'shot').length,
      have = w.pickups.reduce((n, q) => n + q.value, 0) + me.lead + w.slugs.reduce((n, s) => n + s.value, 0);
    expect(have).toBeCloseTo(before + LEAD.tile * 2 - shots * (1 - LEAD.missReturn));
  });

  it('a block out is a tunnel you walk through upright, with solid ground over and under you', () => {
    const w = live(duel()),
      me = w.players[0],
      cut = (x: number, z: number, layer: number) =>
        w.arena.tiles!.forEach((b, i) => {
          const y = me0 - TILE.tall * layer;
          if (
            b.on === undefined &&
            Math.abs(b.max.y - y) < 0.1 &&
            b.min.x < x &&
            b.max.x > x &&
            b.min.z < z &&
            b.max.z > z
          )
            w.openTile(i);
        }),
      me0 = me.pos.y,
      { x, z } = me.pos;
    // Down two, then under the next four.
    for (const layer of [0, 1]) cut(x, z, layer);
    for (let k = 1; k <= 4; k++) cut(x, z - k * TILE.size, 1);
    run(w, 1.2);
    expect(me.pos.y).toBeCloseTo(me0 - TILE.tall * 2);
    run(w, 1.5, q => idle(q).map((i, n) => (n ? i : { ...i, yaw: 0, mz: 1 })));
    expect(me.pos.z).toBeLessThan(z - TILE.size * 3.5);
    expect(me.height).toBe(1.8);
    expect(me.pos.y).toBeCloseTo(me0 - TILE.tall * 2);
    expect(isFree(w.boxes, me.pos.x, me0 - 1, me.pos.z, 0.2, 0.5)).toBe(false);
    // Stairs out of it: one up and along at a time.
    cut(x, z - 4 * TILE.size, 0);
    cut(x, z - 5 * TILE.size, 0);
    run(w, 1.5, q => idle(q).map((i, n) => (n ? i : { ...i, yaw: 0, mz: 1, jump: true })));
    expect(me.pos.y).toBeGreaterThan(me0 - TILE.tall - 0.1);
  });

  it('one shotgun blast opens one layer, not two', () => {
    const w = live(duel()),
      me = w.players[0],
      at = v3(me.pos.x, me.pos.y, me.pos.z - 2);
    me.owned.add('shotgun');
    me.weapon = 'shotgun';
    me.lead = 100;
    const shots = shootAt(w, at, under(w, at)).filter(e => e.t === 'shot').length;
    expect(shots).toBe(1);
    expect(w.arena.tiles![under(w, at)].max.y).toBeCloseTo(me.pos.y - TILE.tall, 1);
  });

  it('drops whoever stood there, and the melt counts for whoever broke it', () => {
    const w = live(duel()),
      [me, foe] = w.players;
    foe.pos = v3(me.pos.x, me.pos.y, me.pos.z - 4.3);
    let events: Ev[] = [];
    events = shootAt(w, v3(foe.pos.x, me.pos.y, foe.pos.z + 0.45), under(w, foe.pos));
    for (let layer = 1; layer < TILE.layers; layer++) {
      (w as unknown as { breakTile(i: number, by: number): void }).breakTile(under(w, foe.pos), 0);
      events = events.concat(run(w, 1));
    }
    const death = events.find(e => e.t === 'death');
    expect(death).toMatchObject({ p: 1, by: 0, fall: true });
    expect(w.kills).toEqual([1, 0]);
    expect(w.wins).toEqual([1, 0]);
    expect(w.phase).toBe('over');
  });

  it('a fall nobody caused is nobody’s kill, and the other side takes the round', () => {
    const w = live(duel());
    w.players[0].pos.y = 0.2;
    const [d] = run(w, 0.1).filter(e => e.t === 'death');
    expect(d).toMatchObject({ p: 0, by: 0, fall: true });
    expect(w.kills).toEqual([0, 0]);
    expect(w.deaths).toEqual([1, 0]);
    expect(w.wins).toEqual([0, 1]);
  });

  it('comes back whole for the next round', () => {
    const w = live(duel()),
      at = v3(w.players[0].pos.x, w.players[0].pos.y, w.players[0].pos.z - 3);
    shootAt(w, at, under(w, at));
    expect(w.tiles!.some(hp => !hp)).toBe(true);
    w.players[1].pos.y = 0.2;
    run(w, 4);
    expect(w.round).toBe(2);
    expect(w.tiles!.every(hp => hp === TILE.hp)).toBe(true);
    expect(w.boxes.length).toBe(w.arena.boxes.length);
  });

  it('lets go of walls, crates and loose lead on top', () => {
    const w = live(duel()),
      me = w.players[0];
    run(w, DT, q => idle(q).map((i, n) => (n ? i : { ...i, wall: true })));
    expect(w.walls.length).toBe(1);
    const at = v3(w.walls[0].box.turn!.x, 0, w.walls[0].box.turn!.z),
      y = me.pos.y;
    w.pickups.push({
      id: 9e6,
      pos: v3(at.x, y + 0.05, at.z),
      vel: v3(),
      value: 5,
      rest: true,
      born: 0,
      pile: -1,
    });
    const t = under(w, at);
    (w as unknown as { breakTile(i: number, by: number): void }).breakTile(t, 0);
    expect(w.walls.length).toBe(0);
    me.pos = v3(-9, y, 10.5);
    run(w, 1);
    expect(w.pickups.find(q => q.id === 9e6)!.pos.y).toBeLessThan(y - 1);
  });

  it('falls away in the end, so no round lasts for ever', () => {
    const w = live(duel()),
      events = run(w, CRUMBLE.after + CRUMBLE.over + 5);
    expect(events.filter(e => e.t === 'crumble').length).toBe(1);
    expect(events.some(e => e.t === 'phase' && e.phase === 'over')).toBe(true);
  });
});

describe('bots on a floor that breaks', () => {
  for (const [players, teams] of [
    [2, 2],
    [6, 2],
    [12, 4],
    [10, 0],
  ])
    it(`${players} players, ${teams || 'no'} teams play to the end`, { timeout: 120000 }, () => {
      const w = new World(5, {
          rules: 'rounds',
          players,
          teams: teams || players,
          rounds: 3,
          arena: MAPS[breakfloorFor(players, teams)],
        }),
        styles = dealStyles(players, 5),
        bots: Bot[] = [];
      for (let i = 0; i < players; i++) bots.push(new Bot(i, SKILLS.normal, i + 1, bots, styles[i]));
      let falls = 0,
        own = 0,
        deaths = 0,
        broke = 0,
        crumbles = 0,
        t = 0,
        most = 0,
        deep = 0;
      const top = w.players[0].pos.y;
      const t0 = performance.now();
      for (; w.phase !== 'matchOver' && t < HZ * 2400; t++) {
        w.step(bots.map(b => b.update(w, DT)));
        most = Math.max(most, w.pickups.length);
        for (const p of w.players) if (p.alive && p.pos.y < top - 1.5) deep += DT / players;
        for (const e of w.events.splice(0)) {
          if (e.t === 'tile') broke++;
          if (e.t === 'crumble') crumbles++;
          if (e.t !== 'death') continue;
          deaths++;
          if (e.fall) falls++;
          if (e.fall && e.by === e.p && !w.crumbling && w.phase === 'live') own++;
        }
      }
      console.log(
        `${players}/${teams}: ${w.round} rounds, ${(t / HZ / w.round).toFixed(0)}s each, ${deaths} deaths, ${falls} falls, ${own} by their own doing, ${(broke / w.round).toFixed(0)} tiles a round, crumbled ${crumbles}, ${(deep / w.round).toFixed(0)}s each underground, most drops ${most}, ${((performance.now() - t0) / t).toFixed(3)} ms a step`,
      );
      expect(w.phase).toBe('matchOver');
      expect(own / deaths).toBeLessThan(0.15);
      expect(deep / w.round).toBeGreaterThan(4);
      expect(tileNavFor(w).standing().length).toBeGreaterThan(0);
    });
});

describe('bots with a plan under the floor', () => {
  it('see it through, and never stand about', { timeout: 60000 }, () => {
    let plans = 0,
      rounds = 0,
      alive = 0,
      idle = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const w = duel(seed),
        bots: Bot[] = [],
        was: unknown[] = [null, null],
        at = [v3(), v3()];
      for (let i = 0; i < 2; i++) bots.push(new Bot(i, SKILLS.normal, seed * 31 + i, bots));
      for (let k = 0; w.phase !== 'matchOver' && k < HZ * 400; k++) {
        w.step(bots.map(b => b.update(w, DT)));
        w.events = [];
        if (w.phase !== 'live') continue;
        bots.forEach((b, i) => {
          const p = w.players[i],
            { scheme, waiting, cutting, sees, mode } = b as unknown as Record<string, unknown>;
          if (scheme && scheme !== was[i]) plans++;
          was[i] = scheme;
          if (k % HZ || !p.alive) return;
          alive++;
          if (dist(p.pos, at[i]) < 0.25 && !waiting && !cutting && !sees && mode !== 'heal') idle++;
          at[i] = { ...p.pos };
        });
      }
      rounds += w.round;
    }
    // Two bots, about 25 seconds a round.
    expect(plans / rounds).toBeLessThan(10);
    expect(idle / alive).toBeLessThan(0.05);
  });
});

describe('bots as a team under the floor', () => {
  it('pick a plan together at the start of a round', () => {
    let together = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const w = new World(seed, { rules: 'rounds', players: 6, teams: 2, arena: MAPS[breakfloorFor(6, 2)] }),
        bots: Bot[] = [];
      for (let i = 0; i < 6; i++)
        bots.push(new Bot(i, SKILLS.normal, seed * 31 + i, bots, dealStyles(6, seed)[i]));
      for (let k = 0; k < HZ; k++) w.step(bots.map(b => b.update(w, DT)));
      for (const team of [0, 1]) {
        const plans = bots
          .filter(b => w.players[b.id].team === team)
          .map(b => (b as unknown as { scheme: { kind: string } | null }).scheme?.kind);
        expect(plans[0]).toBeDefined();
        if (plans.every(k => k === plans[0])) together++;
      }
    }
    expect(together).toBeGreaterThanOrEqual(10);
  });
});

describe('breakfloor online', () => {
  it('everyone ends up with the same floor, joining late included', () => {
    const weather: Weather = { delay: 45, jitter: 12, loss: 0.03, kind: 'udp' };
    const lab = new Lab({
      rules: { rules: 'rounds', players: 4, teams: 2, rounds: 3, arena: MAPS.breakfloor },
      people: [1, 2],
      weather,
      seed: 5,
    }).run(12);
    lab.join(0);
    let broken = 0;
    for (let i = 0; i < 12 && !lab.host.over; i++) {
      lab.run(5);
      broken = Math.max(broken, lab.host.world.tiles!.filter(hp => !hp).length);
      // A moment with nobody shooting, for word to get through.
      const quiet = lab.host.world.tiles!.slice();
      for (const s of lab.seats) s.drive = () => emptyInput();
      lab.run(0.5);
      const now = lab.host.world.tiles!;
      for (const s of lab.seats) {
        s.client.world.tiles!.forEach((hp, k) => {
          if (quiet[k] === now[k]) expect(hp, `tile ${k}`).toBe(now[k]);
        });
        s.drive = undefined;
      }
    }
    expect(broken).toBeGreaterThan(3);
  }, 60000);
});
