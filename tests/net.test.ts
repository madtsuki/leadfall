import { describe, expect, test } from 'vitest';
import { Reader, unwrap, Writer } from '../src/net/bits';
import { readUpload, round, writeUpload } from '../src/net/commands';
import { codec, type Entry } from '../src/net/journal';
import { liveBoxes, turned } from '../src/sim/arena';
import { generate } from '../src/sim/mapgen';
import { MAPS } from '../src/sim/maps';
import { rng } from '../src/sim/math';
import { emptyInput } from '../src/sim/world';
import { at, Lab, report, type Weather } from './netlab';

const near: Weather = { delay: 25, jitter: 8, loss: 0.01, kind: 'udp' };

describe('messages', () => {
  test('numbers come back as written', () => {
    const rand = rng(4),
      w = new Writer(),
      want: [string, number, number][] = [];
    for (let i = 0; i < 4000; i++) {
      const bits = 1 + Math.floor(rand() * 32),
        v = Math.floor(rand() * 2 ** bits),
        kind = ['u', 'v', 's'][i % 3];
      const value = kind === 's' ? (v % 2 ** 30) * (rand() < 0.5 ? -1 : 1) || 0 : v;
      want.push([kind, value, bits]);
      if (kind === 'u') w.u(value, bits);
      else if (kind === 'v') w.v(value, 1 + (bits % 8));
      else w.s(value, 1 + (bits % 8));
    }
    const r = new Reader(w.done());
    for (const [kind, value, bits] of want)
      expect(kind === 'u' ? r.u(bits) : kind === 'v' ? r.v(1 + (bits % 8)) : r.s(1 + (bits % 8))).toBe(value);
    expect(unwrap(3, 65534, 16)).toBe(65539);
    expect(unwrap(65534, 65539, 16)).toBe(65534);
  });

  test('input arrives exactly as it was acted on', () => {
    const rand = rng(9);
    for (let n = 0; n < 300; n++) {
      const commands = Array.from({ length: 1 + (n % 31) }, (_, k) => {
        const i = emptyInput();
        i.mx = Math.round(rand() * 2 - 1);
        i.mz = Math.round(rand() * 2 - 1);
        i.yaw = (rand() - 0.5) * 40;
        i.pitch = (rand() - 0.5) * 2.6;
        i.fire = rand() < 0.4;
        i.melee = rand() < 0.1;
        i.jump = rand() < 0.2;
        i.emote = rand() < 0.1 ? 8 : 0;
        i.select = rand() < 0.1 ? 'shotgun' : null;
        i.wall = rand() < 0.1;
        i.wallAimed = i.wall && rand() < 0.5;
        i.wallTurn = i.wallAimed ? 5 : 0;
        i.aim = { x: (rand() - 0.5) * 200, y: rand() * 20, z: (rand() - 0.5) * 200 };
        const input = round(i);
        return {
          seq: 70000 + k,
          life: 9,
          view: input.fire || input.melee || input.wallAimed ? 1234.5 : 0,
          input,
        };
      });
      const w = new Writer();
      writeUpload(w, { match: 5, got: 40, mask: 0xf0f0f0f0, commands });
      expect(readUpload(new Reader(w.done()), 69990, 44)).toEqual({
        match: 5,
        got: 40,
        mask: 0xf0f0f0f0,
        commands,
      });
    }
  });

  test('damaged messages are refused or harmless', () => {
    const lab = new Lab({
        rules: { rules: 'ffa', players: 4, respawn: 2 },
        people: [0, 1],
        weather: near,
      }).run(4),
      rand = rng(7),
      [a] = lab.seats,
      before = a.link.heard;
    for (let i = 0; i < 5000; i++) {
      const b = Uint8Array.from({ length: Math.floor(rand() * 80) }, () => rand() * 256);
      // The right match number, so it gets past the first check.
      if (b.length) b[0] = (b[0] & 0xf0) | 3;
      for (const f of [() => lab.host.receive(a.link, b, lab.t), () => a.client.receive(b, lab.t)])
        try {
          f();
        } catch (e) {
          expect(e).toBeInstanceOf(RangeError);
        }
      if (i % 50 === 0) lab.host.step(lab.t);
    }
    for (const p of lab.host.world.players)
      for (const v of [p.pos.x, p.pos.y, p.pos.z, p.hp, p.lead]) expect(Number.isFinite(v)).toBe(true);
    expect(before).toBeGreaterThan(0);
  });

  test('events keep their meaning', () => {
    const c = codec(30),
      w = new Writer(),
      list: Entry[] = [
        {
          tick: 1000,
          t: 'wall',
          p: 19,
          id: 19 * 2 ** 26 + 77,
          pos: { x: 1 / 3, y: 0.1, z: -7.7 },
          yaw: 2.2,
          full: 240,
        },
        { tick: 1001, t: 'slugsGone', ids: [5, 900, 3] },
        { tick: 1002, t: 'phase', phase: 'over', winner: -1 },
        { tick: 1003, t: 'slide', p: 4 },
        { tick: 1003, t: 'swing', p: 7, seq: 900, hit: true, on: null },
        { tick: 1003, t: 'flag', did: 'back', team: 3, by: -1 },
        { tick: 1003, t: 'flag', did: 'scored', team: 0, by: 19 },
        { tick: 1003, t: 'post', i: 4, team: 3, from: -1, by: 19 },
        { tick: 1003, t: 'post', i: 0, team: 0, from: 3, by: 0 },
        {
          tick: 1004,
          t: 'death',
          p: 3,
          by: 19,
          force: 32,
          pos: { x: -32, y: -4, z: -32 },
          dir: { x: 0, y: 1, z: 0 },
          weapon: 'sniper',
          head: true,
          run: 12,
          badges: ['quad', 'molten', 'bullseye', 'airborne'],
          fall: false,
        },
        {
          tick: 1005,
          t: 'death',
          p: 2,
          by: 2,
          force: 0,
          pos: { x: 4, y: 0, z: 8 },
          dir: { x: 0, y: 1, z: 0 },
          weapon: 'pistol',
          head: false,
          run: 0,
          badges: [],
          fall: true,
        },
        { tick: 1006, t: 'tile', id: 700, hp: 42 },
        { tick: 1006, t: 'crumble' },
      ];
    for (const e of list) c.write(w, e);
    const r = new Reader(w.done());
    for (const e of list) {
      const got = c.read(r, 1010);
      // Where a body fell is rounded to a few millimetres.
      if (e.t === 'death' && got.t === 'death') {
        for (const k of ['x', 'y', 'z'] as const) expect(got.pos[k]).toBeCloseTo(e.pos[k], 1);
        got.pos = e.pos;
      }
      expect(got).toEqual(e);
    }
  });
});

/** Everyone ends up with the same walls, lead and score as the server. */
function agree(lab: Lab) {
  // Let what is on the way arrive, with nobody doing anything new.
  for (const s of lab.seats) s.drive = c => ({ ...emptyInput(), yaw: c.world.players[0].yaw });
  lab.run(0.1);
  const h = lab.host.world;
  for (const s of lab.seats) {
    const w = s.client.world,
      ids = (l: { id: number }[]) => l.map(q => q.id).sort((a, b) => a - b);
    const missing = ids(w.walls).filter(i => !ids(h.walls).includes(i)).length;
    expect(missing).toBeLessThanOrEqual(1);
    const both = new Set(ids(h.slugs)),
      mine = ids(w.slugs);
    expect(mine.filter(i => !both.has(i)).length).toBeLessThanOrEqual(6);
    expect(both.size - mine.length).toBeLessThanOrEqual(12);
    expect(new Set(mine).size).toBe(mine.length);
  }
}

describe('a match over a network', () => {
  const weathers: [string, Weather, { behind: number; agreed: number }][] = [
    ['50 ms, clean', { delay: 25, jitter: 5, kind: 'udp' }, { behind: 65, agreed: 93 }],
    ['100 ms, 3% lost, UDP', { delay: 50, jitter: 15, loss: 0.03, kind: 'udp' }, { behind: 110, agreed: 88 }],
    [
      '100 ms, 3% lost, WebSocket',
      { delay: 50, jitter: 15, loss: 0.03, kind: 'tcp', lanes: 6 },
      { behind: 115, agreed: 85 },
    ],
    [
      '100 ms, lost in bursts, WebSocket',
      { delay: 50, jitter: 10, loss: 0.02, burst: 4, kind: 'tcp', lanes: 6 },
      { behind: 125, agreed: 85 },
    ],
    ['200 ms', { delay: 100, jitter: 20, loss: 0.01, kind: 'udp' }, { behind: 165, agreed: 85 }],
  ];
  test.each(weathers)(
    '%s: smooth, and hits count as seen',
    (_, weather, want) => {
      const lab = new Lab({
          rules: { rules: 'ffa', players: 6, target: 999, time: 0, respawn: 2 },
          people: [0, 2, 3, 5],
          weather,
        }).run(35),
        r = report(lab);
      expect(r.hits).toBeGreaterThan(30);
      expect(r.agreed).toBeGreaterThan(want.agreed);
      expect(r.behind).toBeLessThan(want.behind);
      expect(r.wrong99).toBeLessThan(0.25);
      expect(r.jerk99).toBeLessThan(0.12);
      expect(r.fix99).toBeLessThan(0.08);
      agree(lab);
    },
    60_000,
  );

  test('your own moves need no correction while nobody touches you', () => {
    const rand = rng(3);
    let i = emptyInput();
    const lab = new Lab({
      rules: { rules: 'ffa', players: 4 },
      people: [0],
      weather: { delay: 60, jitter: 20, loss: 0.03, kind: 'udp' },
      drive: (_, step) => {
        if (step % 20 === 0)
          i = {
            ...emptyInput(),
            mx: Math.round(rand() * 2 - 1),
            mz: rand() < 0.8 ? 1 : -1,
            yaw: i.yaw + (rand() - 0.5),
            sprint: rand() < 0.7,
            jump: rand() < 0.3,
            crouch: rand() < 0.2,
          };
        return i;
      },
    });
    for (const q of lab.host.seats) q.bot = null;
    // Four share the two starts here, so they ease apart first.
    lab.run(4);
    lab.seats[0].client.net.fixes = [];
    lab.run(36);
    expect(at(lab.seats[0].client.net.fixes, 1)).toBeLessThan(0.01);
  });

  test('a full match of twenty people fits in little bandwidth and time', () => {
    const big: number[] = [];
    const lab = new Lab({
      rules: {
        rules: 'kills',
        players: 20,
        teams: 4,
        arena: generate(5, { players: 20, teams: 4 }),
        target: 999,
        time: 0,
        respawn: 3,
      },
      people: Array.from({ length: 20 }, (_, i) => i),
      weather: near,
    });
    for (const s of lab.seats) {
      const was = s.client.receive.bind(s.client);
      s.client.receive = (b, now) => {
        big.push(b.length);
        was(b, now);
      };
    }
    lab.run(12);
    const r = report(lab);
    expect(r.downKBs).toBeLessThan(45);
    expect(r.upKBs).toBeLessThan(15);
    expect(at(big, 0.99)).toBeLessThan(1200);
    agree(lab);
  }, 60_000);
});

describe('flags over a network', () => {
  // The last seat is on the last team, so every number has to be turned round to put them on team 0.
  test('everyone sees the same flags in the same places, as their own team 0', () => {
    const lab = new Lab({
      rules: { rules: 'flag', players: 9, teams: 3, arena: MAPS.trivet, target: 999, time: 0, respawn: 2 },
      people: [0, 4, 8],
      skill: 'normal',
      weather: { delay: 40, jitter: 15, loss: 0.03, kind: 'udp' },
    });
    const w = lab.host.world,
      was: string[] = [];
    let carried = 0,
      lying = 0;
    for (const s of lab.seats) expect(s.client.world.flags[0].home).toEqual(w.flags[w.teamOf(s.id)].home);
    lab.run(60, i => {
      const now = w.flags.map(f => (f.by >= 0 ? `${f.by}` : f.away ? 'down' : 'home'));
      was.push(now.join());
      if (i < 600 || i % 20) return;
      for (const s of lab.seats) {
        const c = s.client,
          at = was[Math.round(c.view) - 1]?.split(',');
        // Only while nothing has changed hands for a moment, so rounding of the time shown doesn't matter.
        if (!at || was.slice(Math.round(c.view) - 5, Math.round(c.view) + 5).some(q => q !== at.join()))
          continue;
        c.world.flags.forEach((f, t) => {
          const real = at[c.team(t)];
          expect(f.by >= 0 ? `${c.remote(f.by)}` : f.away ? 'down' : 'home').toBe(real);
          if (f.by > 0) {
            carried++;
            // Whoever has one is never hidden.
            if (c.world.players[f.by].alive) expect(c.world.players[f.by].hidden).toBe(false);
          }
          if (real !== 'down') return;
          lying++;
          const there = w.flags[c.team(t)];
          if (there.away && there.by < 0)
            expect(Math.hypot(f.pos.x - there.pos.x, f.pos.z - there.pos.z)).toBeLessThan(0.1);
        });
      }
    });
    expect(carried).toBeGreaterThan(20);
    expect(lying).toBeGreaterThan(0);
    // Not every match has somebody score within the minute: this one goes on until they do.
    const scored = () => w.points.some(n => n > 0);
    for (let t = 0; t < 24 && !scored(); t++) lab.run(10);
    lab.run(1);
    expect(scored()).toBe(true);
    for (const s of lab.seats) expect(s.events.flag).toBeGreaterThan(3);
    agree(lab);
  }, 60_000);
});

describe('when things go wrong', () => {
  test('a one second dropout recovers by itself, and nothing is lost for good', () => {
    const lab = new Lab({
        rules: { rules: 'ffa', players: 4, target: 999, time: 0, respawn: 2 },
        people: [0, 1],
        weather: near,
      }).run(8),
      [a] = lab.seats;
    a.up.cut = a.down.cut = true;
    lab.run(1);
    a.up.cut = a.down.cut = false;
    lab.run(3);
    expect(a.client.quiet(a.clock(lab.t))).toBeLessThan(100);
    const p = lab.host.world.players[0],
      q = a.client.world.players[0];
    expect(Math.hypot(p.pos.x - q.pos.x, p.pos.z - q.pos.z)).toBeLessThan(2.5);
    agree(lab);
  });

  test('sending input faster than time passes gains nothing', () => {
    const walk = (extra: number) => {
      const lab = new Lab({
          rules: { rules: 'practice', players: 2 },
          people: [0],
          weather: { delay: 5, kind: 'udp' },
          drive: () => ({ ...emptyInput(), mz: 1, mx: 0, sprint: true, yaw: 1.2 }),
        }),
        s = lab.seats[0];
      lab.run(1.5, () => {
        for (let i = 0; i < extra; i++)
          s.client.step({ ...emptyInput(), mz: 1, sprint: true, yaw: 1.2 }, s.clock(lab.t));
      });
      return { clock: lab.host.world.players[0].clock };
    };
    expect(walk(2).clock).toBeLessThan(walk(0).clock + 0.12);
  });

  test('someone can arrive in the middle and see everything', () => {
    const lab = new Lab({
      rules: {
        rules: 'kills',
        players: 6,
        teams: 2,
        arena: generate(5, { players: 6, teams: 2 }),
        target: 999,
        time: 0,
        respawn: 2,
      },
      people: [0],
      weather: near,
    }).run(12);
    lab.join(4);
    lab.run(5);
    const s = lab.seats[1];
    expect(s.client.world.players[0].team).toBe(0);
    expect(s.client.world.teamOf(0)).toBe(0);
    expect(s.client.local(s.client.remote(3))).toBe(3);
    for (let i = 0; i < 6; i++)
      expect(s.client.team(Math.floor(i / 3))).toBe(Math.floor(s.client.local(i) / 3));
    agree(lab);
  });

  test('everyone sees the same points in domination, each from their own side', () => {
    const lab = new Lab({
        rules: {
          rules: 'domination',
          players: 9,
          teams: 3,
          arena: MAPS.quarry,
          target: 999,
          time: 0,
          respawn: 2,
        },
        people: [0, 4, 8],
        weather: near,
        seed: 3,
      }),
      w = lab.host.world;
    let checked = 0,
      last = '',
      since = 0;
    for (let i = 0; i < 60 * 20; i++) {
      lab.run(0.05);
      const now = w.posts.map(q => `${q.team}${q.by}${q.contested}`).join();
      since = now === last ? since + 1 : 0;
      last = now;
      // Long enough for the news to have got there.
      if (since < 12) continue;
      for (const { client: c } of lab.seats)
        c.world.posts.forEach((q, k) => {
          const there = w.posts[k],
            side = (t: number) => (t < 0 ? -1 : c.team(t));
          expect(q).toMatchObject({
            at: there.at,
            team: side(there.team),
            by: side(there.by),
            contested: there.contested,
          });
        });
      checked++;
    }
    expect(checked).toBeGreaterThan(50);
    expect(w.points.reduce((a, b) => a + b)).toBeGreaterThan(20);
    for (const s of lab.seats) expect(s.events.post).toBeGreaterThan(3);
  }, 60_000);

  test('rounds, lives and the point all reach the end for everyone', () => {
    const arena = generate(8, { players: 4, teams: 2 });
    for (const rules of [
      { rules: 'rounds', players: 4, teams: 2, rounds: 2 },
      { rules: 'point', players: 4, teams: 2, target: 8, respawn: 2, time: 0, stay: 30 },
      { rules: 'domination', players: 4, teams: 2, target: 8, respawn: 2, time: 0 },
      { rules: 'kills', players: 4, teams: 2, target: 5, lives: 2, respawn: 2, time: 0 },
    ] as const) {
      const lab = new Lab({ rules: { ...rules, arena }, people: [1, 2], weather: near, seed: 5 });
      for (let i = 0; i < 20 && !lab.host.over; i++) lab.run(10);
      expect(lab.host.over, rules.rules).toBe(true);
      // The host stops being stepped by the lab: a real room carries on for a moment so the end gets through.
      for (let i = 0; i < 60; i++) {
        lab.host.step(lab.t);
        lab.run(DT);
      }
      for (const s of lab.seats) {
        expect(s.client.world.phase, rules.rules).toBe('matchOver');
        expect(s.events.phase).toBeGreaterThan(1);
        lab.host.world.kills.forEach((k, id) => expect(s.client.world.kills[s.client.local(id)]).toBe(k));
      }
    }
  }, 60_000);
});
const DT = 1 / 120;

describe('cheating', () => {
  test('claiming never to have heard of a wall does not make it go away', () => {
    const lab = new Lab({
      rules: { rules: 'ffa', players: 4, respawn: 2, time: 0, target: 999 },
      people: [0],
      weather: near,
    }).run(4);
    const h = lab.host as unknown as {
        play: (l: unknown, p: unknown, c: unknown) => void;
        cover: () => unknown[];
      },
      w = lab.host.world,
      p = w.players[0],
      { link } = lab.seats[0];
    const box = { ...turned(0, 0, 0, 1, 2, 0.2, 0), wallId: 777 };
    w.walls.push({ id: 777, owner: 1, box, hp: 160, full: 160, yaw: 0, born: w.time - 2, mined: 0 });
    w.boxes = liveBoxes(
      w.arena,
      w.walls.map(q => q.box),
    );
    h.play(link, p, {
      seq: link.done + 1,
      life: p.life & 15,
      view: lab.host.tick,
      known: 0,
      input: emptyInput(),
    });
    (lab.host as unknown as { actor: unknown }).actor = { p, known: link.known, human: true };
    expect(h.cover()).toContain(w.boxes.find(b => b.wallId === 777) ?? w.walls.at(-1)!.box);
  });

  test('alloys are the same for everyone, and choosing one works across the network', () => {
    let asked = false;
    const lab = new Lab({
      rules: { rules: 'ffa', players: 4, target: 999, time: 0, respawn: 2, alloys: true },
      people: [0, 1],
      weather: { delay: 60, jitter: 15, loss: 0.02, kind: 'udp' },
    });
    lab.run(1);
    lab.host.world.ore.fill(450);
    lab.run(24, () => (asked ||= lab.seats.some(s => s.client.world.players[0].smelt > 0)));
    lab.run(1);
    const w = lab.host.world;
    expect(w.builds.filter(b => b).length).toBeGreaterThan(2);
    for (const s of lab.seats) {
      expect(s.client.world.builds[0]).toBe(w.builds[s.id]);
      expect(Math.abs(s.client.world.ore[0] - w.ore[s.id])).toBeLessThan(120);
    }
    agree(lab);
  }, 60000);

  test('your own helmet shows on your side, and is gone once it breaks', () => {
    const lab = new Lab({
      rules: { rules: 'ffa', players: 2, target: 999, time: 0, respawn: 2, alloys: true },
      people: [0],
      weather: near,
      drive: () => emptyInput(),
    });
    lab.run(1);
    const mine = () => lab.seats[0].client.world.players[0].helm,
      p = lab.host.world.players[lab.seats[0].id];
    expect(mine()).toBe(false);
    p.helm = true;
    lab.run(0.5);
    expect(mine()).toBe(true);
    p.helm = false;
    lab.run(0.5);
    expect(mine()).toBe(false);
  });

  test('with the whole team out, everyone left is sent; with a teammate still in it, not', () => {
    const lab = new Lab({
      rules: { players: 6, teams: 3, arena: generate(4, { players: 6, teams: 3 }) },
      people: [0],
      weather: near,
      // Nobody fights: only who is told what matters here.
      drive: () => emptyInput(),
    });
    const w = lab.host.world,
      c = lab.seats[0].client.world,
      up = () => c.players.filter(p => p.alive && p.team !== c.players[0].team);
    (lab.host as unknown as { mightSee: () => boolean }).mightSee = () => false;
    while (w.phase === 'countdown') lab.run(0.1);
    for (const p of w.players) p.safe = 999;
    lab.run(2);
    w.players[0].alive = false;
    lab.run(1);
    expect(up().some(p => p.hidden)).toBe(true);
    for (const p of w.players) if (p.team === w.players[0].team) p.alive = false;
    lab.run(1);
    expect(up().length).toBe(4);
    expect(up().every(p => !p.hidden)).toBe(true);
  });

  test('in the fog a teammate sees for you, but only what nothing hides from you', () => {
    const arena = { ...generate(3, { players: 4, teams: 2 }), boxes: [] };
    for (const [fog, blocked, hidden] of [
      [true, false, false],
      [true, true, true],
    ]) {
      const lab = new Lab({
        rules: { rules: 'kills', players: 4, teams: 2, arena, fog, target: 99, time: 0 },
        people: [0],
        weather: near,
        drive: () => emptyInput(),
      });
      const host = lab.host as unknown as {
          mightSee: (a: { id: number }, b: { id: number }) => boolean;
          clear: () => boolean;
        },
        c = lab.seats[0].client.world;
      // Only your teammate is near them.
      host.mightSee = a => a.id === 1;
      host.clear = () => !blocked;
      while (lab.host.world.phase === 'countdown') lab.run(0.1);
      for (const p of lab.host.world.players) p.safe = 999;
      lab.run(3);
      expect(c.players[2].hidden).toBe(hidden);
    }
  });

  test('players out of sight are not sent, and never go missing in plain view', () => {
    let open = 0;
    for (const [players, teams, weather, fog] of [
      [10, 0, { delay: 90, jitter: 15, loss: 0.02, kind: 'udp' }, false],
      [20, 4, near, false],
      [20, 4, near, true],
    ] as [number, number, Weather, boolean][]) {
      const lab = new Lab({
        rules: {
          rules: teams ? 'kills' : 'ffa',
          players,
          teams: teams || players,
          arena: generate(4, { players, teams }),
          respawn: 2,
          time: 0,
          target: 999,
          fog,
        },
        people: [0, 1, 2, 3, 4],
        weather,
      }).run(25);
      const r = report(lab);
      console.log(players, 'players:', JSON.stringify(r));
      expect(r.hidden).toBeGreaterThan(8);
      // The fog of war keeps more people from you, not just out of the picture.
      if (fog) expect(r.hidden).toBeGreaterThan(open);
      open = r.hidden;
      // About 0.0007 on average with ten players, but one map and its fights can come to twice another's.
      expect(r.missed / (lab.seats.length * 25 * 60 * players)).toBeLessThan(0.0012);
    }
  }, 60000);
});
