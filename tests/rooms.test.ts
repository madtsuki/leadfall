import { describe, expect, test, vi } from 'vitest';
import { readConfig } from '../server/config';
import { makeLog } from '../server/log';
import { OnePool } from '../server/pool';
import { type Conn, Rooms } from '../server/rooms';
import { navGrid } from '../src/ai/nav';
import { Client } from '../src/net/client';
import { Lanes } from '../src/net/lanes';
import { BREAK, cleanName, readOptions, type ToClient, type ToServer, VERSION } from '../src/net/protocol';
import { develop } from '../src/net/reel';
import { load } from '../src/settings';
import { generate } from '../src/sim/mapgen';
import { emptyInput } from '../src/sim/world';

const DEFAULTS = load(null, false),
  settle = () => new Promise(r => setTimeout(r));

/** A server with a clock the test turns, and people on perfect connections. */
function place() {
  let now = 1000;
  const pool = new OnePool(() => now),
    rooms = new Rooms(
      async (seed, players, teams) => {
        const arena = generate(seed, { players, teams });
        return { arena, grid: navGrid(arena) };
      },
      () => now,
      pool,
      readConfig({}).rooms,
      makeLog('error'),
    );
  const person = (name: string, token?: string, at?: string) => {
    const got: ToClient[] = [],
      lanes = new Lanes();
    let client: Client | null = null,
      shut = false;
    const conn: Conn = {
      lanes,
      place: at,
      close: () => (shut = true),
      say: m => {
        got.push(JSON.parse(JSON.stringify(m)));
        if (m.t === 'start') client = new Client(JSON.parse(JSON.stringify(m.start)), (_, b) => me.play(b));
      },
    };
    lanes.add({ open: () => !shut, waiting: () => 0, send: b => client?.receive(b, now) });
    const me = rooms.connect(conn);
    const say = (m: ToServer) => me.hear(m);
    say({ t: 'hello', v: VERSION, name, look: DEFAULTS, token, rtc: false });
    const last = <T extends ToClient['t']>(t: T) =>
      got.filter(m => m.t === t).pop() as Extract<ToClient, { t: T }> | undefined;
    return {
      got,
      say,
      last,
      room: () => last('room')!.room!,
      token: () => last('hi')!.token,
      drop: () => {
        shut = true;
        me.gone();
      },
      get client() {
        return client;
      },
      get shut() {
        return shut;
      },
    };
  };
  const pass = (seconds: number, people: ReturnType<typeof person>[] = []) => {
    for (let i = 0; i < seconds * 120; i++) {
      now += 1000 / 120;
      rooms.run();
      if (i % 30 === 0) rooms.tend();
      for (const p of people) {
        p.client?.step(emptyInput(), now);
        p.client?.update(now, 1 / 120);
      }
    }
  };
  return { rooms, person, pass, pool };
}

describe('rooms', () => {
  test('friends meet by code, pick sides and play the same match', async () => {
    const { person, pass } = place(),
      a = person('Ada'),
      b = person('Bo');
    a.say({ t: 'create', options: { ...DEFAULTS, mode: 'teams', goal: 'kills', teams: 2, team: 2 } });
    const { code } = a.room();
    b.say({ t: 'join', code: ` ${code.toLowerCase()} ` });
    expect(a.room().players.map(p => [p.name, p.team])).toEqual([
      ['Ada', 0],
      ['Bo', 1],
    ]);
    b.say({ t: 'team', team: 0 });
    expect(b.room().players.map(p => p.team)).toEqual([0, 0]);
    // Only the host may change things or start.
    b.say({ t: 'options', options: { team: 5 } });
    b.say({ t: 'begin' });
    expect(a.room()).toMatchObject({ phase: 'lobby', options: { team: 2 } });
    a.say({ t: 'begin' });
    await settle();
    pass(1, [a, b]);
    const s = a.last('start')!;
    expect(a.last('seats')!.seats.filter(q => q.name).length).toBe(2);
    expect(b.client!.world.players.length).toBe(4);
    expect(b.client!.local(s.start.you)).toBe(1); // the same team, seen from the other seat
  });

  test('a fifth can not squeeze into a room for four', () => {
    const { person } = place(),
      a = person('A');
    a.say({ t: 'create', options: { ...DEFAULTS, mode: 'ffa', ffa: 4 } });
    const more = ['B', 'C', 'D', 'E'].map(n => person(n));
    for (const p of more) p.say({ t: 'join', code: a.room().code });
    expect(more[3].last('problem')!.what).toBe('full');
    a.say({ t: 'options', options: { mode: 'duel' } });
    // Taken, as the size may be changed next, though it can't be started like that.
    expect(a.room().options.mode).toBe('duel');
    a.say({ t: 'begin' });
    expect(a.last('problem')!.what).toBe('tooSmall');
    expect(a.room().phase).toBe('lobby');
    a.say({ t: 'options', options: { mode: 'teams', goal: 'flag', teams: 2, team: 2 } });
    expect(a.room().options).toMatchObject({ mode: 'teams', goal: 'flag', team: 2 });
    expect(a.room().players.filter(p => p.team === 0)).toHaveLength(2);
  });

  test('whoever joins midway gets a body that is still in it', async () => {
    const { person, pass, rooms } = place(),
      a = person('Ada'),
      b = person('Bo');
    a.say({
      t: 'create',
      options: { ...DEFAULTS, mode: 'teams', goal: 'kills', lives: 1, teams: 2, team: 3 },
    });
    a.say({ t: 'begin' });
    await settle();
    pass(1, [a]);
    const room = [...(rooms as unknown as { rooms: Map<string, { match: unknown }> }).rooms.values()][0],
      { where } = room.match as { where: { at: (i: number) => { alive: boolean } } },
      at = where.at.bind(where);
    // The first two bodies of the other team are out for good.
    where.at = i => ({ ...at(i), alive: i === 5 });
    b.say({ t: 'join', code: a.room().code });
    pass(1, [a, b]);
    expect(b.last('start')!.start.you).toBe(5);
  });

  test('someone who drops keeps their place, and a bot stands in meanwhile', async () => {
    const { person, pass, rooms } = place(),
      a = person('Ada'),
      b = person('Bo');
    a.say({ t: 'create', options: { ...DEFAULTS, mode: 'ffa', ffa: 4 } });
    b.say({ t: 'join', code: a.room().code });
    a.say({ t: 'begin' });
    await settle();
    pass(1, [a, b]);
    const seat = b.last('start')!.start.you,
      token = b.token();
    b.drop();
    pass(6, [a]);
    expect(a.room().players.find(p => p.name === 'Bo')!.here).toBe(false);
    expect(a.last('seats')!.seats[seat].name).toBe(null);
    const again = person('Bo', token);
    expect(again.last('hi')!.back).toBe(true);
    expect(again.last('start')!.start.you).toBe(seat);
    pass(1, [a, again]);
    expect(a.last('seats')!.seats[seat].name).toBe('Bo');
    expect(again.client!.net.snaps).toBeGreaterThan(50);
    // The host leaving hands the room over. Everyone leaving closes it.
    a.say({ t: 'leave' });
    expect(again.room().host).toBe(again.room().you);
    again.drop();
    pass(125);
    expect(rooms.rooms.size).toBe(0);
  });

  test('the same player in a second tab takes over from the first', () => {
    const { person } = place(),
      a = person('Ada');
    a.say({ t: 'create', options: DEFAULTS });
    const b = person('Ada', a.token());
    expect(a.last('problem')!.what).toBe('replaced');
    expect(a.shut).toBe(true);
    expect(b.room().players.length).toBe(1);
  });

  test('quick match puts people together, and goes on to another match by itself', async () => {
    const { person, pass, rooms, pool } = place(),
      a = person('A');
    a.say({ t: 'quick', games: ['duel'] });
    await settle();
    pass(1, [a]);
    const b = person('B');
    b.say({ t: 'quick', games: ['duel'] });
    expect(rooms.rooms.size).toBe(1);
    expect(b.last('start')).toBeTruthy();
    const c = person('C');
    c.say({ t: 'quick', games: ['duel'] });
    await settle();
    expect(rooms.rooms.size).toBe(2);
    // End the first match by hand.
    const g = [...pool.pit.matches.values()][0].host,
      number = a.last('start')!.start.match;
    (g.world as unknown as { setPhase: (p: string, t: number, w: number) => void }).setPhase(
      'matchOver',
      0,
      1,
    );
    pass(3, [a, b]);
    expect(a.last('end')).toMatchObject({ winner: 1, next: BREAK });
    expect(a.room().phase).toBe('results');
    // Nobody did anything worth showing, and that is said too.
    expect(a.last('plays')).toEqual({ t: 'plays', best: null, all: [] });
    pass(BREAK, [a, b]);
    await settle();
    pass(1, [a, b]);
    expect(a.last('start')!.start.match).not.toBe(number);
  });

  test('whoever drops around the end of a match hears how it ended, and plays the next one', async () => {
    const { person, pass, pool } = place(),
      a = person('A'),
      b = person('B');
    a.say({ t: 'quick', games: ['duel'] });
    b.say({ t: 'quick', games: ['duel'] });
    await settle();
    pass(1, [a, b]);
    const number = a.last('start')!.start.match;
    b.drop();
    const g = [...pool.pit.matches.values()][0].host;
    (g.world as unknown as { setPhase: (p: string, t: number, w: number) => void }).setPhase(
      'matchOver',
      0,
      1,
    );
    pass(6, [a]);
    expect(b.last('end')).toBeUndefined();
    // During the results.
    const back = person('B', b.token());
    expect(back.last('hi')!.back).toBe(true);
    expect(back.last('end')!.winner).toBe(1);
    expect(back.last('end')!.next).toBeLessThan(BREAK);
    expect(back.last('end')!.next).toBeGreaterThan(0);
    expect(back.room().phase).toBe('results');
    // Gone again while the next map is being built, or as it starts.
    back.drop();
    pass(BREAK - 4, [a]);
    await settle();
    pass(1, [a]);
    const last = person('B', b.token());
    pass(1, [a, last]);
    expect(last.last('end')).toBeUndefined();
    expect(last.last('start')!.start.match).not.toBe(number);
    expect(last.client!.net.snaps).toBeGreaterThan(5);
  });

  test(
    'everyone is sent the play of the game, and any best moment they ask for',
    { timeout: 60_000 },
    async () => {
      const { person, pass, pool } = place(),
        a = person('A'),
        b = person('B');
      a.say({ t: 'create', options: { ...DEFAULTS, mode: 'ffa', ffa: 4, field: 'made', skill: 'hard' } });
      b.say({ t: 'join', code: a.room().code });
      a.say({ t: 'begin' });
      await settle();
      const { world } = [...pool.pit.matches.values()][0].host,
        kills = () => world.stats.filter(s => s.kills > 0).length;
      for (let s = 0; s < 120 && kills() < 2; s++) pass(1, [a, b]);
      expect(a.last('plays')).toBeUndefined();
      (world as unknown as { setPhase: (p: string, t: number, w: number) => void }).setPhase(
        'matchOver',
        0,
        1,
      );
      pass(3, [a, b]);
      // Everyone hears how it went for everyone, though only people have a course.
      const { recap } = a.last('end')!;
      expect(recap!.map(r => r.titles.length > 0)).toEqual([true, true, true, true]);
      expect(recap!.filter(r => r.course).length).toBe(2);
      expect(b.last('end')!.recap).toEqual(recap);
      const { best, all } = a.last('plays')!;
      expect(all.length).toBeGreaterThan(1);
      expect(best!.by).toBe(all[0].by);
      expect(b.last('plays')).toEqual(a.last('plays'));
      // Both see the same player in it, whatever number they have there.
      for (const p of [a, b]) {
        const c = p.client!,
          film = develop(best!, c.world, { local: i => c.local(i), team: t => c.team(t) });
        film.play(1);
        const star = film.players()[c.local(best!.by)];
        expect(star.id).toBe(c.local(best!.by));
        expect(star.alive).toBe(true);
      }
      // Nobody else's is made before somebody wants it, and then only once.
      const { host } = [...pool.pit.matches.values()][0],
        made = vi.spyOn(host, 'moment');
      b.say({ t: 'moment', seat: all[1].by });
      expect(b.last('moment')!.clip.by).toBe(all[1].by);
      expect(a.last('moment')).toBeUndefined();
      b.say({ t: 'moment', seat: 99 });
      // Nobody gets to have them sent over and over.
      for (let i = 0; i < 50; i++) b.say({ t: 'moment', seat: all[1].by });
      expect(b.got.filter(m => m.t === 'moment').length).toBe(all.length * 2);
      a.say({ t: 'moment', seat: all[1].by });
      expect(a.last('moment')).toEqual(b.last('moment'));
      expect(made).toHaveBeenCalledTimes(1);
    },
  );

  test('nothing typed by a player can carry markup or nonsense settings', () => {
    expect(cleanName('  <img src=x onerror=alert(1)>  ')).toBe('img srcx onerror');
    expect(cleanName('Zoë  Ω 7')).toBe('Zoë Ω 7');
    expect(cleanName({})).toBe('');
    expect(
      readOptions({ mode: 'ffa', ffa: 4000, kills: '5', __proto__: { team: 9 } }, DEFAULTS),
    ).toMatchObject({
      mode: 'ffa',
      ffa: 6,
      kills: 10,
      team: 3,
    });
    const { person } = place(),
      a = person('');
    for (const m of [
      null,
      5,
      { t: 'join' },
      { t: 'team', team: 'x' },
      { t: 'options', options: 7 },
      { t: 'quick' },
    ])
      if (m) a.say(m as ToServer);
    expect(a.last('problem')!.what).toBe('notFound');
  });

  test('one address can not fill the server, and others still get in', () => {
    const { person } = place(),
      crowd = Array.from({ length: 10 }, (_, i) => person(`P${i}`, undefined, '1.1.1.1'));
    for (const p of crowd) p.say({ t: 'create', options: DEFAULTS });
    expect(crowd.filter(p => p.last('problem')?.what === 'busy').length).toBe(2);
    const other = person('Zed', undefined, '2.2.2.2');
    other.say({ t: 'create', options: DEFAULTS });
    expect(other.room().code).toHaveLength(5);
  });

  test('a restart waits for matches being played and starts no more', async () => {
    const { person, pass, rooms, pool } = place(),
      a = person('A'),
      b = person('B');
    a.say({ t: 'create', options: DEFAULTS });
    a.say({ t: 'begin' });
    b.say({ t: 'create', options: DEFAULTS });
    await settle();
    pass(1, [a]);
    rooms.close();
    expect(a.last('closing')).toBeTruthy();
    // Nothing to wait for, so they are sent to the new server at once.
    expect(b.last('problem')!.what).toBe('restarted');
    expect(b.shut).toBe(true);
    const c = person('C');
    c.say({ t: 'quick', games: ['duel'] });
    expect(c.last('problem')!.what).toBe('restarting');
    expect(rooms.live).toBe(1);
    const g = [...pool.pit.matches.values()][0].host;
    (g.world as unknown as { setPhase: (p: string, t: number, w: number) => void }).setPhase(
      'matchOver',
      0,
      0,
    );
    pass(3, [a]);
    expect(a.last('end')!.winner).toBe(0);
    // Nothing to wait for, though its best moments can still be watched.
    expect(rooms.live).toBe(0);
    expect(a.shut).toBe(false);
    pass(16, [a]);
    expect(a.last('problem')!.what).toBe('restarted');
    expect(pool.pit.matches.size).toBe(0);
  });

  test('an old version is told to reload', () => {
    const { rooms } = place(),
      got: ToClient[] = [];
    rooms
      .connect({ lanes: new Lanes(), close: () => {}, say: m => got.push(m) })
      .hear({ t: 'hello', v: 0, name: 'x', look: DEFAULTS, rtc: false });
    expect(got).toEqual([{ t: 'problem', what: 'version' }]);
  });
});

test('traffic moves off a connection that has stopped answering', () => {
  const sent = [0, 0, 0],
    lanes = new Lanes();
  [0, 1, 2].forEach(i => lanes.add({ open: () => true, waiting: () => 0, send: () => void sent[i]++ }));
  const arrived = new Set<number>();
  for (let n = 0; n < 60; n++) {
    const before = [...sent];
    lanes.send(n, new Uint8Array(1), n * 16, 80);
    // The middle one is stuck.
    if (sent[1] === before[1]) arrived.add(n);
    lanes.got(id => arrived.has(id - 3) && arrived.has(id));
  }
  expect(sent[1]).toBeLessThan(6);
  expect(sent[0] + sent[2]).toBeGreaterThan(54);
});
