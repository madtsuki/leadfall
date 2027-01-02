import { describe, expect, test } from 'vitest';
import { readConfig } from '../server/config';
import { makeLog } from '../server/log';
import type { FromPit } from '../server/pit';
import type { Pool, Ring } from '../server/pool';
import { Rooms, split } from '../server/rooms';
import { type Game, gameOf, GAMES } from '../src/games';
import { Lanes } from '../src/net/lanes';
import { BREAK, PARTY, type ToClient, type ToServer, VERSION } from '../src/net/protocol';
import { load, type Twist, TWISTS } from '../src/settings';

const DEFAULTS = load(null, false),
  settle = () => new Promise(r => setImmediate(r));

/** A server whose matches only end when the test says so. */
function place() {
  let now = 1000;
  const live = new Set<number>(),
    ring = {
      send: (m: { t: string; id: number }) => {
        if (m.t === 'open') live.add(m.id);
        if (m.t === 'close') live.delete(m.id);
      },
    } as unknown as Ring,
    pool = { hear: () => {}, pick: () => ring, run: () => Infinity } as unknown as Pool & {
      hear: (m: FromPit) => void;
    },
    rooms = new Rooms(
      () => Promise.reject(new Error('no maps here')),
      () => now,
      pool,
      { ...readConfig({}).rooms, perIp: 500 },
      makeLog('error'),
    );
  const person = (name: string, token?: string) => {
    const got: ToClient[] = [],
      me = rooms.connect({ lanes: new Lanes(), close: () => {}, say: m => void got.push(m) });
    me.hear({ t: 'hello', v: VERSION, name, look: DEFAULTS, token, rtc: false });
    return {
      name,
      say: (m: ToServer) => me.hear(m),
      drop: () => me.gone(),
      token: me.token()!,
      room: () => got.flatMap(m => (m.t === 'room' ? [m.room!] : [])).pop()!,
      trouble: () => got.flatMap(m => (m.t === 'problem' ? [m.what] : [])).pop(),
    };
  };
  type Person = ReturnType<typeof person>;
  const wait = (s: number) => {
    for (let t = 0; t < s; t += 0.25) {
      now += 250;
      rooms.run();
      rooms.tend();
    }
  };
  return {
    rooms,
    person,
    wait,
    /** A party of these, the first of them leading. */
    party: (...names: string[]) => {
      const all = names.map(n => person(n));
      all[0].say({ t: 'create', options: DEFAULTS });
      for (const p of all.slice(1)) p.say({ t: 'join', code: all[0].room().code });
      return all;
    },
    end: () => {
      for (const id of [...live]) pool.hear({ t: 'end', id, winner: 0, stats: [], recap: [] });
    },
    /** Until the next public match has begun. */
    next: async () => {
      wait(2 + BREAK);
      await settle();
    },
    side: (p: Person) => p.room().players.find(q => q.id === p.room().you)!.team,
  };
}

test('groups are put on sides whole, or not at all', () => {
  expect(split([3, 2, 2], [4, 3])).toEqual([1, 0, 0]);
  expect(split([3, 3, 2], [4, 4])).toBe(null);
  expect(split([1, 1], [4, 4])).toEqual([0, 1]);
  expect(split([], [0, 0])).toEqual([]);
});

describe('special rules in public matches', () => {
  const on = (p: { room: () => { options: Record<Twist, string> } }) =>
    TWISTS.filter(t => p.room().options[t] === 'on');
  /** Somebody alone in a new public match, as often as it takes to get this rule. */
  const until = (twist: Twist) => {
    for (;;) {
      const at = place(),
        a = at.person('A');
      a.say({ t: 'quick', games: ['kills'], twists: [...TWISTS] });
      if (on(a)[0] === twist) return { ...at, a };
    }
  };

  test('are all fine at first, and none is a choice too', () => {
    expect(DEFAULTS.twists).toEqual([...TWISTS]);
    expect(load('{"twists":[]}', false).twists).toEqual([]);
    expect(load('{"twists":["nightfall","nonsense"]}', false).twists).toEqual(['nightfall']);
    expect(load('{"twists":"fog"}', false).twists).toEqual([...TWISTS]);
  });

  test('come one at a time, now and then, and never to someone who unticked them', () => {
    const roll = (twists: Twist[]) =>
      Array.from({ length: 900 }, () => {
        const a = place().person('A');
        a.say({ t: 'quick', games: ['kills'], twists });
        return on(a);
      });
    const all = roll([...TWISTS]);
    expect(all.every(l => l.length < 2)).toBe(true);
    for (const t of TWISTS) {
      const n = all.filter(l => l.includes(t)).length;
      expect(n).toBeGreaterThan(80);
      expect(n).toBeLessThan(230);
    }
    // Turning one down doesn't bring the other more often.
    const night = roll(['nightfall']);
    expect(night.some(l => l.includes('fog'))).toBe(false);
    expect(night.filter(l => l.length).length).toBeLessThan(230);
    expect(roll([]).some(l => l.length)).toBe(false);
  });

  test('keep those who turned them down out of a match that has one', async () => {
    const { a, person } = until('fog');
    await settle();
    const b = person('B'),
      c = person('C');
    b.say({ t: 'quick', games: ['kills'], twists: ['nightfall'] });
    c.say({ t: 'quick', games: ['kills'], twists: ['fog'] });
    expect(b.room().code).not.toBe(a.room().code);
    expect(c.room().code).toBe(a.room().code);
  });

  test('are only rolled for the next match if everyone there is fine with them', async () => {
    const { person, end, next } = place(),
      a = person('A'),
      b = person('B');
    a.say({ t: 'quick', games: ['kills', 'flag'], twists: [] });
    await settle();
    b.say({ t: 'quick', games: ['kills', 'flag'], twists: [...TWISTS] });
    expect(b.room().code).toBe(a.room().code);
    for (let i = 0; i < 40; i++) {
      end();
      await next();
      expect(on(b)).toEqual([]);
    }
    a.say({ t: 'leave' });
    let some = 0;
    for (let i = 0; i < 60; i++) {
      end();
      await next();
      some += on(b).length;
    }
    expect(some).toBeGreaterThan(0);
  });

  test("go by the leader's ticks in a party", async () => {
    const { party } = place(),
      [a, b] = party('A', 'B');
    b.say({ t: 'aim', twists: [...TWISTS] });
    expect(a.room().twists).toEqual([]);
    a.say({ t: 'aim', twists: ['nightfall'] });
    expect(b.room().twists).toEqual(['nightfall']);
    a.say({ t: 'quick', games: ['kills'], twists: ['nightfall'] });
    await settle();
    expect(b.room()).toMatchObject({ open: true, twists: ['nightfall'] });
    expect(on(b)).not.toContain('fog');
  });
});

describe('what Quick match looks for', () => {
  test('is everything at first, and whatever was ticked after that', () => {
    expect(DEFAULTS.quick).toEqual([...GAMES]);
    // From when it was one mode.
    expect(load('{"quick":"teams"}', false).quick).toEqual([...GAMES]);
    expect(load('{"quick":[]}', false).quick).toEqual([...GAMES]);
    expect(load('{"quick":["flag","nonsense","duel","flag"]}', false).quick).toEqual(['duel', 'flag']);
  });

  test('each game can be found, and people who share one meet in the fullest room', async () => {
    const { person, rooms } = place();
    for (const g of GAMES) {
      const a = person('A');
      a.say({ t: 'quick', games: [g] });
      expect(gameOf(a.room().options)).toBe(g);
    }
    await settle();
    expect(rooms.rooms.size).toBe(GAMES.length);
    const b = person('B'),
      c = person('C');
    b.say({ t: 'quick', games: ['flag'] });
    c.say({ t: 'quick', games: [...GAMES] });
    expect(c.room().code).toBe(b.room().code);
    expect(c.room().players.length).toBe(3);
  });

  test('a duel is only started for those who want nothing else', () => {
    for (let i = 0; i < 40; i++) {
      const a = place().person('A');
      a.say({ t: 'quick', games: [...GAMES] });
      expect(a.room().options.mode).not.toBe('duel');
    }
  });
});

describe('a party', () => {
  test('goes into a match together, on one side', async () => {
    const { person, party, side } = place(),
      alone = ['X', 'Y', 'Z'].map(n => person(n));
    for (const p of alone) p.say({ t: 'quick', games: ['kills'] });
    await settle();
    const three = party('A', 'B', 'C');
    three[0].say({ t: 'quick', games: ['kills'] });
    expect(three[2].room()).toMatchObject({ open: true, party: true, lead: false });
    expect(three[0].room().code).toBe(alone[0].room().code);
    expect(new Set(three.map(side)).size).toBe(1);
    expect(
      three[0]
        .room()
        .players.filter(p => p.mate)
        .map(p => p.name),
    ).toEqual(['A', 'B', 'C']);
    // With another stranger there is one place left, which is no use to a pair.
    person('V').say({ t: 'quick', games: ['kills'] });
    expect(alone[0].room().players.length).toBe(7);
    const pair = party('D', 'E');
    pair[0].say({ t: 'quick', games: ['kills'] });
    expect(pair[0].room().code).not.toBe(alone[0].room().code);
    expect(side(pair[0])).toBe(side(pair[1]));
  });

  test('is taken along by its leader only, into games for more than one', () => {
    const { party } = place(),
      [a, b] = party('A', 'B');
    b.say({ t: 'quick', games: ['ffa'] });
    b.say({ t: 'aim', find: false, games: ['flag'] });
    expect(b.room()).toMatchObject({ open: false, find: true, games: [...GAMES] });
    a.say({ t: 'aim', find: false, games: ['flag', 'duel'] });
    expect(b.room()).toMatchObject({ find: false, games: ['duel', 'flag'] });
    a.say({ t: 'quick', games: ['duel'] });
    expect(a.trouble()).toBe('partyDuel');
    a.say({ t: 'quick', games: ['duel', 'flag'] });
    expect(gameOf(b.room().options)).toBe('flag');
  });

  test('can be bigger than the match it is set to play by itself, which then has to change', () => {
    const { party } = place(),
      all = party('A', 'B', 'C', 'D');
    // Still set to a duel, which keeps nobody out but can't be played.
    all[0].say({ t: 'begin' });
    expect(all[0].trouble()).toBe('tooSmall');
    all[0].say({ t: 'options', options: { mode: 'ffa', ffa: 6 } });
    all[0].say({ t: 'begin' });
    expect(all[3].room()).toMatchObject({ open: false, phase: 'playing' });
  });

  test('of five is not let into a public match', () => {
    const { party, person } = place(),
      [a] = party('A');
    a.say({ t: 'options', options: { mode: 'ffa', ffa: 6 } });
    for (const n of ['B', 'C', 'D', 'E']) person(n).say({ t: 'join', code: a.room().code });
    expect(a.room().players.length).toBe(5);
    a.say({ t: 'quick', games: ['ffa'] });
    expect(a.trouble()).toBe('partyBig');
    expect(a.room().open).toBe(false);
  });

  test('comes back whole with its leader, and one by one without', () => {
    const { party, rooms, side } = place(),
      [a, b, c] = party('A', 'B', 'C'),
      { code } = a.room();
    a.say({ t: 'quick', games: ['flag'] });
    b.say({ t: 'back' });
    expect(b.room()).toMatchObject({ code, open: false, waits: false });
    expect(b.room().players.map(p => p.out)).toEqual([true, false, true]);
    expect(a.room().players.length).toBe(2);
    b.say({ t: 'follow' });
    expect(b.room().open).toBe(true);
    expect(side(b)).toBe(side(a));
    a.say({ t: 'back' });
    for (const p of [a, b, c]) expect(p.room()).toMatchObject({ code, open: false });
    expect(c.room().players.every(p => !p.out)).toBe(true);
    expect(rooms.rooms.size).toBe(1);
  });

  test('a friend with the link joins the match, or the next one if there is no place', async () => {
    const { party, person, side, end, next } = place(),
      [a, b] = party('A', 'B'),
      { code } = a.room();
    a.say({ t: 'quick', games: ['kills', 'flag'] });
    await settle();
    const c = person('C');
    c.say({ t: 'join', code });
    expect(c.room().open).toBe(true);
    expect(side(c)).toBe(side(a));
    // Strangers, until only the other side has places. One of them sits with the party.
    const rest = ['V', 'W', 'X', 'Y'].map(n => person(n));
    for (const p of rest) p.say({ t: 'quick', games: ['kills', 'flag'] });
    expect(rest[3].room().code).toBe(a.room().code);
    const beside = rest.find(p => side(p) === side(a));
    if (!beside) {
      const more = person('Z');
      more.say({ t: 'quick', games: ['kills', 'flag'] });
      expect(side(more)).toBe(side(a));
      rest[0].say({ t: 'leave' });
    }
    const d = person('D');
    d.say({ t: 'join', code });
    expect(d.room()).toMatchObject({ open: false, waits: true, code });
    end();
    await next();
    expect(d.room().open).toBe(true);
    expect(new Set([a, b, c, d].map(side)).size).toBe(1);
  });

  test('a leader in a public duel comes back after it to whoever is waiting', async () => {
    const { party, person, end, next, rooms } = place(),
      [a] = party('A'),
      { code } = a.room();
    a.say({ t: 'quick', games: ['duel'] });
    const rival = person('R');
    rival.say({ t: 'quick', games: ['duel'] });
    await settle();
    expect(rival.room().code).toBe(a.room().code);
    expect(a.room().home).toBe(false);
    const b = person('B');
    b.say({ t: 'join', code });
    // Both are told, and the duel is played to its end.
    expect(b.room()).toMatchObject({ open: false, waits: true, home: true, code });
    expect(a.room()).toMatchObject({ open: true, home: true });
    expect(rival.room()).toMatchObject({ open: true, home: false });
    end();
    await next();
    for (const p of [a, b]) expect(p.room()).toMatchObject({ open: false, code, phase: 'lobby' });
    expect(a.room().lead).toBe(true);
    expect(rival.room()).toMatchObject({ open: true, phase: 'playing' });
    // And from there they can go on together.
    a.say({ t: 'quick', games: ['kills'] });
    expect(b.room().code).toBe(a.room().code);
    expect(b.room().open).toBe(true);
    expect(rooms.rooms.size).toBe(3);
  });

  test('someone who was reconnecting follows once back', () => {
    const { party, person, side } = place(),
      [a, b] = party('A', 'B');
    b.drop();
    a.say({ t: 'quick', games: ['point'] });
    expect(a.room().players.length).toBe(1);
    const again = person('B', b.token);
    expect(again.room().open).toBe(true);
    expect(side(again)).toBe(side(a));
  });

  test('whose leader is gone is led by someone in the match', async () => {
    const { party, wait, person } = place(),
      [a, b, c] = party('A', 'B', 'C');
    a.say({ t: 'quick', games: ['ffa'] });
    await settle();
    b.say({ t: 'back' });
    a.drop();
    wait(5);
    expect(c.room().lead).toBe(true);
    expect(b.room().lead).toBe(false);
    // Back as one of the party, still in the match.
    const again = person('A', a.token);
    expect(again.room()).toMatchObject({ open: true, lead: false, party: true });
    c.say({ t: 'leave' });
    expect(again.room().lead).toBe(true);
    again.say({ t: 'leave' });
    expect(b.room()).toMatchObject({ lead: true, open: false });
  });
});

describe('between public matches', () => {
  test('the game changes to another that everyone there likes', async () => {
    const { person, end, next } = place(),
      a = person('A'),
      b = person('B');
    a.say({ t: 'quick', games: ['ffa', 'kills', 'flag'] });
    b.say({ t: 'quick', games: ['ffa', 'kills', 'flag', 'point'] });
    await settle();
    expect(b.room().code).toBe(a.room().code);
    for (let i = 0; i < 12; i++) {
      const was = gameOf(a.room().options);
      end();
      await next();
      expect(a.room().phase).toBe('playing');
      expect(gameOf(a.room().options)).not.toBe(was);
      expect(['ffa', 'kills', 'flag']).toContain(gameOf(a.room().options));
    }
  });

  test('a quiet room goes into a fuller one', async () => {
    const { person, rooms, end, next, wait } = place(),
      [a, b, c] = ['A', 'B', 'C'].map(n => person(n));
    c.say({ t: 'quick', games: ['flag'] });
    b.say({ t: 'quick', games: ['flag', 'ffa'] });
    a.say({ t: 'quick', games: ['ffa'] });
    await settle();
    expect(b.room().code).toBe(c.room().code);
    c.say({ t: 'leave' });
    expect(rooms.rooms.size).toBe(2);
    end();
    wait(2);
    expect(b.room().phase).toBe('results');
    expect(b.room().next).toBeGreaterThan(5);
    await next();
    expect(rooms.rooms.size).toBe(1);
    expect(b.room().code).toBe(a.room().code);
    expect(b.room()).toMatchObject({ phase: 'playing' });
    expect(gameOf(b.room().options)).toBe('ffa');
  });
});

test('whatever people do, parties stay whole and everyone plays only what they like', async () => {
  let seed = 7;
  const rand = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  const { rooms, person, wait, end } = place(),
    crowd = Array.from({ length: 24 }, (_, i) => ({ ...person(`P${i}`), here: true }));
  let out = 0,
    moved = 0;
  for (let i = 0; i < 3000; i++) {
    const k = rand(crowd.length),
      p = crowd[k],
      act = rand(20);
    if (!p.here) crowd[k] = { ...person(p.name, p.token), here: true };
    else if (act < 2) p.say({ t: 'create', options: DEFAULTS, games: GAMES.filter(() => rand(2)) });
    else if (act < 7) {
      const parties = [...rooms.rooms.values()].filter(r => !r.open);
      if (parties.length) p.say({ t: 'join', code: parties[rand(parties.length)].code });
    } else if (act < 12) p.say({ t: 'quick', games: GAMES.filter(() => rand(3)) as Game[] });
    else if (act < 13) p.say({ t: 'back' });
    else if (act < 14) p.say({ t: 'follow' });
    else if (act < 15) p.say({ t: 'leave' });
    else if (act < 16) {
      p.drop();
      p.here = false;
    } else if (act < 17) p.say({ t: 'begin' });
    else if (act < 18) end();
    else wait(rand(6));
    if (rand(3) === 0) await settle();

    for (const r of rooms.rooms.values()) {
      for (const m of r.members) expect(m.room).toBe(r);
      if (!r.open) {
        expect(r.party).toContain(r.host);
        for (const m of r.party) expect(m.party).toBe(r);
        const away = new Set(r.out.map(m => m.room));
        expect(away.size).toBeLessThan(2);
        if (r.host!.room === r) expect(r.out.length).toBe(0);
        out += r.out.length;
        continue;
      }
      expect(r.members.length).toBeGreaterThan(0);
      expect(r.members.length).toBeLessThanOrEqual(r.size);
      if (r.phase === 'results') continue;
      moved++;
      const game = gameOf(r.options);
      for (const m of r.members) {
        expect(m.games).toContain(game);
        if (r.options.mode !== 'teams') continue;
        expect(r.members.filter(q => q.team === m.team).length).toBeLessThanOrEqual(PARTY);
        for (const q of r.members) if (m.party && q.party === m.party) expect(q.team).toBe(m.team);
      }
    }
  }
  expect(out).toBeGreaterThan(500);
  expect(moved).toBeGreaterThan(500);
}, 30_000);
