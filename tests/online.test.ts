import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Host, type Link } from '../src/net/host';
import { Online, type Trouble } from '../src/net/online';
import type { RoomState, ToClient, ToServer } from '../src/net/protocol';
import { readLook } from '../src/net/protocol';
import { load } from '../src/settings';
import { matchRules } from '../src/net/protocol';

const OPTIONS = { ...load(null, false), mode: 'ffa', ffa: 4, field: 'made' } as RoomState['options'];

/** The browser's end of a connection, with the test as the network and the server. */
class Wire {
  static OPEN = 1;
  static all: Wire[] = [];
  /** No network at all: nothing opens. */
  static down = false;
  /** Opens, and then nobody answers. */
  static mute = false;
  readyState = 0;
  bufferedAmount = 0;
  said: ToServer[] = [];
  onopen?: () => void;
  onmessage?: (e: { data: unknown }) => void;
  onclose?: () => void;
  constructor(readonly url: string) {
    Wire.all.push(this);
    if (!Wire.down)
      setTimeout(() => {
        if (this.readyState) return;
        this.readyState = 1;
        this.onopen?.();
      }, 20);
  }
  send(b: unknown) {
    if (typeof b !== 'string' || !b.startsWith('{')) return;
    const m = JSON.parse(b) as ToServer;
    this.said.push(m);
    if (m.t === 'hello' && !Wire.mute) answer(this, m.token);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    setTimeout(() => this.onclose?.());
  }
  hear(m: ToClient) {
    if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(m) });
  }
}
const mains = () => Wire.all.filter(w => !w.url.includes('?lane')),
  main = () => mains().at(-1)!;
/** What the server does when someone comes, or comes back. */
let answer: (w: Wire, token?: string) => void;

const room = (phase: RoomState['phase']): ToClient => ({
  t: 'room',
  room: {
    code: 'ABCDE',
    open: true,
    phase,
    you: 1,
    host: 1,
    players: [{ id: 1, name: 'A', team: 0, here: true, out: false, mate: false }],
    find: false,
    games: [],
    twists: [],
    lead: false,
    party: false,
    waits: false,
    next: 0,
    options: OPTIONS,
  },
});

describe('keeping a connection', () => {
  let online: Online, host: Host, link: Link, playing: boolean, beating: boolean;
  let lost: boolean[], troubles: Trouble[], starts: number, ends: number;
  let server: ReturnType<typeof setInterval>[];
  const wait = (s: number) => vi.advanceTimersByTimeAsync(s * 1000);
  const begin = (w: Wire) => {
    link = host.join(0, performance.now(), (_, b) => {
      if (playing && main().readyState === 1)
        main().onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
      return true;
    });
    w.hear({ t: 'start', start: host.start(link), seats: [], options: OPTIONS });
  };

  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'],
    });
    vi.stubGlobal('WebSocket', Wire);
    Object.assign(Wire, { all: [], down: false, mute: false });
    lost = [];
    troubles = [];
    starts = ends = 0;
    playing = beating = true;
    host = new Host({ match: 3, seed: 1, rules: matchRules(OPTIONS).rules, skill: 'easy' });
    answer = (w, token) => {
      w.hear({ t: 'hi', token: 'me', back: !!token });
      if (!token) return;
      begin(w);
      w.hear(room('playing'));
    };
    online = new Online({
      room: () => {},
      start: () => starts++,
      seats: () => {},
      stats: () => {},
      end: () => ends++,
      plays: () => {},
      moment: () => {},
      lost: now => lost.push(now),
      closing: () => {},
      problem: p => troubles.push(p),
      voice: () => {},
      chat: () => {},
      slow: () => {},
    });
    server = [
      setInterval(() => playing && host.step(performance.now()), 1000 / 120),
      setInterval(() => beating && main()?.hear({ t: 'beat' }), 3000),
    ];
    const opened = online.open('A', readLook(undefined));
    await wait(0.1);
    await opened;
    begin(main());
    main().hear(room('playing'));
    await wait(3);
    expect(online.client!.net.snaps).toBeGreaterThan(50);
    lost = [];
  });
  afterEach(() => {
    online.close();
    server.forEach(clearInterval);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const end = async () => {
    playing = false;
    main().hear({ t: 'end', winner: 0, stats: [], next: 12 });
    main().hear(room('results'));
    await wait(0.1);
  };

  test('the quiet between two matches is not a lost connection', async () => {
    await end();
    await wait(11);
    main().hear(room('building'));
    await wait(20);
    expect(lost).toEqual([]);
    expect(mains().length).toBe(1);
    playing = true;
    begin(main());
    main().hear(room('playing'));
    await wait(10);
    expect(starts).toBe(2);
    expect(mains().length).toBe(1);
  });

  test('a match that goes silent is brought back, in one go', async () => {
    playing = beating = false;
    await wait(3);
    expect(lost).toEqual([]);
    await wait(3);
    expect(lost[0]).toBe(true);
    playing = beating = true;
    await wait(3);
    expect(lost.at(-1)).toBe(false);
    expect(starts).toBe(2);
    await wait(20);
    expect(mains().length).toBeLessThanOrEqual(3);
    expect(mains().filter(w => w.readyState === 1).length).toBe(1);
    expect(troubles).toEqual([]);
  });

  test('a network that is gone for half a minute costs nothing but that', async () => {
    Wire.down = true;
    main().close();
    await wait(30);
    expect(lost).toContain(true);
    expect(troubles).toEqual([]);
    Wire.down = false;
    await wait(12);
    expect(lost.at(-1)).toBe(false);
    expect(starts).toBe(2);
    expect(troubles).toEqual([]);
  });

  test('a network that stays away is given up on, and not tried for ever', async () => {
    Wire.down = true;
    main().close();
    await wait(70);
    expect(troubles).toEqual(['lost']);
    const tried = mains().length;
    await wait(60);
    expect(mains().length).toBe(tried);
  });

  test('a server that takes the connection but never answers is tried again', async () => {
    Wire.mute = true;
    main().close();
    await wait(10);
    Wire.mute = false;
    await wait(10);
    expect(lost.at(-1)).toBe(false);
    expect(starts).toBe(2);
  });

  test('a connection that dies between matches is noticed', async () => {
    await end();
    await wait(4);
    beating = false;
    await wait(13);
    expect(lost[0]).toBe(true);
    expect(mains().length).toBeGreaterThan(1);
  });

  test('a server that sends no beats is left alone between matches', async () => {
    beating = false;
    main().close();
    await wait(2);
    lost = [];
    await end();
    await wait(40);
    expect(lost).toEqual([]);
  });

  test('a match that fell through meanwhile is not waited for', async () => {
    playing = false;
    answer = w => {
      w.hear({ t: 'hi', token: 'me', back: true });
      w.hear(room('lobby'));
    };
    main().close();
    await wait(2);
    expect(troubles).toEqual(['buildFailed']);
  });

  test('a match that ended meanwhile shows its result', async () => {
    playing = false;
    answer = w => {
      w.hear({ t: 'hi', token: 'me', back: true });
      w.hear({ t: 'end', winner: 0, stats: [], next: 5 });
      w.hear(room('lobby'));
    };
    main().close();
    await wait(20);
    expect(ends).toBe(1);
    expect(troubles).toEqual([]);
    expect(mains().length).toBe(2);
  });

  test('leaving while it is down stops the trying', async () => {
    Wire.down = true;
    main().close();
    await wait(2);
    online.close();
    const tried = mains().length;
    Wire.down = false;
    await wait(20);
    expect(mains().length).toBe(tried);
    expect(troubles).toEqual([]);
  });
});
