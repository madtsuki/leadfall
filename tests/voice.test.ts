import { expect, test } from 'vitest';
import { readConfig } from '../server/config';
import { makeLog } from '../server/log';
import { OnePool } from '../server/pool';
import { type Conn, Rooms } from '../server/rooms';
import { navGrid } from '../src/ai/nav';
import { Lanes } from '../src/net/lanes';
import { type ToClient, VERSION } from '../src/net/protocol';
import { EARSHOT, Leveler, Order, packVoice, PIECE, RATE, readSpeech } from '../src/net/voice';
import { load } from '../src/settings';
import { generate } from '../src/sim/mapgen';
import { rng } from '../src/sim/math';

/** Runs seconds of sound through the limiter and measures the last half second. */
function through(secs: number, f: (t: number, i: number) => number) {
  const l = new Leveler(),
    all: number[] = [];
  let peak = 0,
    i = 0;
  while (i < secs * RATE) {
    const x = Float32Array.from({ length: PIECE }, () => f(i / RATE, i++));
    for (const v of l.process(x)) {
      peak = Number.isFinite(v) ? Math.max(peak, Math.abs(v)) : Infinity;
      all.push(v);
    }
  }
  const rms = (a: number[]) => Math.sqrt(a.reduce((q, v) => q + v * v, 0) / a.length);
  return { peak, end: rms(all.slice(-RATE / 2)), all, rms };
}

test('speech passes, and nothing anyone sends can blare', () => {
  const rand = rng(2);
  // Syllables at an ordinary level, with the gaps speech has.
  const word = (t: number) => (t % 0.5 < 0.28 ? 0.13 * Math.sin(2 * Math.PI * 190 * t) : 0);
  const talk = through(4, word),
    raw = talk.rms(Array.from({ length: RATE * 4 }, (_, i) => word(i / RATE)));
  expect(talk.rms(talk.all) / raw).toBeGreaterThan(0.85);
  for (const f of [
    (t: number) => 4 * Math.sign(Math.sin(2 * Math.PI * 1000 * t)), // a square wave far past full
    () => (rand() - 0.5) * 8,
    (t: number) => (t < 2 ? 0 : 3 * Math.sin(2 * Math.PI * 3000 * t)), // silence, then a scream
    (t: number) => (t % 0.3 < 0.01 ? 4 : 0), // clicks
    () => NaN,
    () => Infinity,
  ]) {
    const r = through(6, f);
    expect(r.peak).toBeLessThanOrEqual(0.4501);
    expect(r.end).toBeLessThan(0.125);
  }
  // Noise that never lets up ends well under speech.
  expect(through(8, () => (rand() - 0.5) * 2).end).toBeLessThan(0.06);
});

test('pieces come out in order, without waiting long for a lost one', () => {
  const o = new Order(45),
    p = (n: number) => Uint8Array.of(n & 255);
  const got: number[] = [];
  const take = (now: number) => got.push(...o.take(now).map(b => b[0]));
  o.add(65534, p(1), 0);
  take(0);
  o.add(0, p(3), 20);
  take(20);
  expect(got).toEqual([1]);
  o.add(65535, p(2), 30);
  take(30);
  expect(got).toEqual([1, 2, 3]);
  o.add(2, p(5), 50); // number 1 never comes
  take(60);
  expect(got.length).toBe(3);
  take(96);
  expect(got).toEqual([1, 2, 3, 5]);
  o.add(1, p(4), 97);
  take(97);
  expect(got.length).toBe(4);
});

/** A room with three people in it, before its match. */
function three() {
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
    ),
    look = load(null, false);
  const person = (name: string) => {
    const said: ToClient[] = [],
      heard: Uint8Array[] = [],
      lanes = new Lanes();
    lanes.add({ open: () => true, waiting: () => 0, send: b => void (b[0] === 0xef && heard.push(b)) });
    const conn: Conn = { lanes, close: () => {}, say: m => void said.push(m) },
      me = rooms.connect(conn);
    me.hear({ t: 'hello', v: VERSION, name, look, rtc: false });
    me.hear({ t: 'voice', on: true, mute: [] });
    return { ...me, said, heard };
  };
  const [a, b, c] = ['A', 'B', 'C'].map(person);
  a.hear({ t: 'create', options: { ...look, mode: 'ffa', ffa: 4 } });
  const room = [...rooms.rooms.values()][0];
  for (const p of [b, c]) p.hear({ t: 'join', code: room.code });
  const begin = async () => {
    a.hear({ t: 'begin' });
    await new Promise(r => setTimeout(r));
    return [...pool.pit.matches.values()][0];
  };
  return { a, b, c, room, rooms, begin, pass: (ms: number) => void (now += ms) };
}

test('in a fight the server passes speech only to those near, willing and not muting', async () => {
  const { a, b, c, room, begin, pass } = three(),
    g = await begin(),
    w = g.host.world,
    // Where people are reaches the rooms a step at a time.
    move = () => {
      w.players.forEach((p, i) => g.where.put(i, { ...p.pos, alive: p.alive, by: -1 }));
      g.where.fighting = true;
    },
    [sa, sb, sc] = room.members.map(m => m.seat);
  w.players[sb].pos = { ...w.players[sa].pos, x: w.players[sa].pos.x + EARSHOT - 2 };
  w.players[sc].pos = { ...w.players[sa].pos, x: w.players[sa].pos.x + EARSHOT + 2 };
  const say = (n: number, size = 60) => {
    move();
    a.play(packVoice(n, new Uint8Array(size).fill(7)));
  };
  say(300);
  expect(b.heard.length).toBe(1);
  expect(readSpeech(b.heard[0])).toMatchObject({ id: room.members[0].id, direct: false, n: 300 });
  expect(readSpeech(b.heard[0])!.sound.length).toBe(60);
  expect(c.heard.length + a.heard.length).toBe(0);
  // Too big, or far more than anyone can say.
  say(1, 900);
  expect(b.heard.length).toBe(1);
  for (let i = 0; i < 400; i++) say(i);
  expect(b.heard.length).toBeLessThanOrEqual(26);
  pass(1000);
  const so = b.heard.length;
  b.hear({ t: 'voice', on: true, mute: [room.members[0].id] });
  say(5);
  b.hear({ t: 'voice', on: false, mute: [] });
  say(6);
  expect(b.heard.length).toBe(so);
  b.hear({ t: 'voice', on: true, mute: [] });
  a.hear({ t: 'voice', on: false, mute: [] });
  say(7);
  a.hear({ t: 'voice', on: true, mute: [] });
  w.players[sa].alive = false;
  say(8);
  expect(b.heard.length).toBe(so);
  w.players[sa].alive = true;
  say(9);
  expect(b.heard.length).toBe(so + 1);
});

test('a kill lets the two talk for a while, wherever they are', async () => {
  const { a, b, c, room, rooms, begin, pass } = three(),
    g = await begin(),
    w = g.host.world,
    [sa, sb, sc] = room.members.map(m => m.seat),
    run = (secs: number) => {
      for (let i = 0; i < secs * 60; i++) {
        pass(1000 / 60);
        rooms.run();
      }
    },
    /** Who hears it, and how. */
    say = (p: typeof a) => {
      for (const q of [a, b, c]) q.heard.length = 0;
      pass(1000);
      p.play(packVoice(1, new Uint8Array(60)));
      return [a, b, c].map(q => q.heard.map(h => (readSpeech(h)!.direct ? 'direct' : 'near')).join());
    };
  while (w.phase !== 'live') run(0.1);
  // Nobody is near anybody, and nobody can really be hurt.
  const hold = () => {
    w.players.forEach(p => {
      p.safe = 99;
    });
    run(0.05);
    // Further apart than any arena is wide.
    w.players.forEach((_, i) => g.where.put(i, { ...g.where.at(i), x: i * 1000 }));
  };
  hold();
  expect(say(a)).toEqual(['', '', '']);
  w.players[sb].alive = false;
  w.events.push({
    t: 'death', p: sb, by: sa, pos: w.players[sb].pos, dir: { x: 0, y: 0, z: 1 }, force: 1,
    weapon: 'pistol', head: false, run: 1, badges: [], fall: false,
  }); // prettier-ignore
  hold();
  expect(say(a)).toEqual(['', 'direct', '']);
  expect(say(b)).toEqual(['direct', '', '']);
  expect(say(c)).toEqual(['', '', '']);
  expect(sc).not.toBe(sb);
  for (let i = 0; i < 220; i++) hold();
  expect(say(a)).toEqual(['', '', '']);
  expect(say(b)).toEqual(['', '', '']);
});

test('everyone in the room is heard in the lobby, before a round and once it is decided', async () => {
  const { a, b, c, room, rooms, begin, pass } = three(),
    id = room.members[0].id,
    say = () => {
      for (const q of [a, b, c]) q.heard.length = 0;
      pass(1000);
      a.play(packVoice(1, new Uint8Array(60)));
      return [a, b, c].map(q => q.heard.length);
    };
  expect(say()).toEqual([0, 1, 1]);
  expect(readSpeech(b.heard[0])).toMatchObject({ id, direct: true });
  b.hear({ t: 'voice', on: true, mute: [id] });
  expect(say()).toEqual([0, 0, 1]);
  b.hear({ t: 'voice', on: true, mute: [] });
  const g = await begin(),
    w = g.host.world;
  const step = () => {
    pass(20);
    rooms.run();
  };
  step();
  expect(w.phase).toBe('countdown');
  expect(say()).toEqual([0, 1, 1]);
  // The dead are heard too once nobody is fighting.
  w.phase = 'over';
  w.players[room.members[0].seat].alive = false;
  g.where.put(room.members[0].seat, { x: 1e4, y: 0, z: 0, alive: false, by: -1 });
  g.where.fighting = false;
  expect(say()).toEqual([0, 1, 1]);
  // And when the match has ended, on the results and back in the lobby.
  g.where.fighting = true;
  room.match!.over = true;
  expect(say()).toEqual([0, 1, 1]);
  room.shut();
  room.phase = 'lobby';
  expect(say()).toEqual([0, 1, 1]);
});
