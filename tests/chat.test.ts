import { expect, test } from 'vitest';
import { readConfig } from '../server/config';
import { makeLog } from '../server/log';
import { OnePool } from '../server/pool';
import { Rooms } from '../server/rooms';
import { Lanes } from '../src/net/lanes';
import { cleanChat, MAX_CHAT, type ToClient, VERSION } from '../src/net/protocol';
import { load } from '../src/settings';

const DEFAULTS = load(null, false);

function place() {
  let now = 1000;
  const rooms = new Rooms(
    () => Promise.reject(new Error('no maps here')),
    () => now,
    new OnePool(() => now),
    readConfig({}).rooms,
    makeLog('error'),
  );
  const person = (name: string) => {
    const got: ToClient[] = [],
      me = rooms.connect({ lanes: new Lanes(), close: () => {}, say: m => void got.push(m) });
    me.hear({ t: 'hello', v: VERSION, name, look: DEFAULTS, rtc: false });
    return {
      say: me.hear,
      write: (text: unknown) => me.hear({ t: 'chat', text: text as string }),
      room: () => got.flatMap(m => (m.t === 'room' && m.room ? [m.room] : [])).pop()!,
      lines: () => got.flatMap(m => (m.t === 'chat' ? [[m.id, m.text]] : [])),
      slowed: () => got.filter(m => m.t === 'slow').length,
    };
  };
  return { person, wait: (ms: number) => (now += ms) };
}
const four = { ...DEFAULTS, mode: 'ffa', ffa: 4 } as const;

test('a line reaches everyone in the room, its writer too, and nobody outside', () => {
  const { person } = place(),
    [a, b, c] = ['Ada', 'Bo', 'Cy'].map(person);
  a.say({ t: 'create', options: four });
  b.say({ t: 'join', code: a.room().code });
  c.say({ t: 'create', options: four });
  a.write('  hello   there ');
  const line = [[a.room().you, 'hello there']];
  expect([a.lines(), b.lines(), c.lines()]).toEqual([line, line, []]);
});

test('nothing empty or broken is passed on, and nothing is said outside a room', () => {
  const { person } = place(),
    a = person('Ada');
  a.write('anyone?');
  a.say({ t: 'create', options: four });
  for (const bad of ['', '   ', '\u200b', 7, null, { a: 1 }]) a.write(bad);
  expect(a.lines()).toEqual([]);
});

test('a flood is stopped and its writer told, until some time has passed', () => {
  const { person, wait } = place(),
    a = person('Ada');
  a.say({ t: 'create', options: four });
  for (let i = 0; i < 6; i++) a.write(`line ${i}`);
  expect([a.lines().length, a.slowed()]).toEqual([4, 2]);
  wait(1500);
  a.write('again');
  expect(a.lines().length).toBe(5);
});

test('a line is one line, of a sensible length, in any language', () => {
  expect(cleanChat('one\ntwo\u202e\u0000')).toBe('one two');
  expect(cleanChat('Grüße, 你好 👋')).toBe('Grüße, 你好 👋');
  expect([...cleanChat('👋'.repeat(300))].length).toBe(MAX_CHAT);
});
