import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { Worker } from 'node:worker_threads';
import { deflateRawSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { giveNav, type NavGrid } from '../src/ai/nav';
import { Lanes, type Lane } from '../src/net/lanes';
import { LANES, PACKED, type ToClient, type ToServer } from '../src/net/protocol';
import type { Arena } from '../src/sim/arena';
import { type Conn, type MapMaker, Rooms } from './rooms';
import { openRtc, readyRtc } from './rtc';

const PORT = Number(process.env.PORT) || 8787;

// ------------------------------------------------------------------ maps, on another thread

let jobs = 0;
const waiting = new Map<number, { ok: (a: Arena) => void; no: (e: Error) => void }>();
let mapper: Worker | null = null;
function thread() {
  if (mapper) return mapper;
  const w = new Worker(new URL(/* @vite-ignore */ './mapper.js', import.meta.url));
  const fail = (e: Error) => {
    mapper = null;
    for (const j of waiting.values()) j.no(e);
    waiting.clear();
  };
  w.on('message', (m: { id: number; arena?: Arena; grid?: NavGrid; error?: string }) => {
    const j = waiting.get(m.id);
    waiting.delete(m.id);
    if (!m.arena) return j?.no(new Error(m.error));
    giveNav(m.arena, m.grid!);
    j?.ok(m.arena);
  });
  w.on('error', fail);
  w.on('exit', () => fail(new Error('map thread stopped')));
  return (mapper = w);
}
const makeMap: MapMaker = (seed, players, teams) =>
  new Promise((ok, no) => {
    const id = ++jobs;
    waiting.set(id, { ok, no });
    thread().postMessage({ id, seed, players, teams });
  });

const rooms = new Rooms(makeMap, () => performance.now());

// ------------------------------------------------------------------ the game's own files, if they are here

const dist = resolve(process.env.STATIC ?? 'dist');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const web = createServer((req, res) => {
  let path = '/';
  try {
    path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  } catch {
    /* treat it as the front page */
  }
  if (path === '/health') {
    res.setHeader('content-type', 'application/json');
    return res.end(JSON.stringify({ ok: true, rooms: rooms.rooms.size, players: rooms.people }));
  }
  const file = join(dist, path.endsWith('/') ? `${path}index.html` : path);
  if (!file.startsWith(dist + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.statusCode = 404;
    return res.end('Not found');
  }
  res.setHeader('content-type', TYPES[extname(file)] ?? 'application/octet-stream');
  if (path.startsWith('/assets/')) res.setHeader('cache-control', 'public, max-age=31536000, immutable');
  createReadStream(file)
    .on('error', () => res.destroy())
    .pipe(res);
});

// ------------------------------------------------------------------ connections

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });
const perPlace = new Map<string, number>();
const MAX_EACH = Number(process.env.MAX_PER_IP) || 240;
/** Behind a host's proxy every player seems to come from the same place: the last address it adds is the real one. */
const placeOf = (r: IncomingMessage) =>
  String(r.headers['x-forwarded-for'] ?? '')
    .split(',')
    .pop()!
    .trim() ||
  r.socket.remoteAddress ||
  '';

/** Players waiting for their other lanes, by their secret. */
const byToken = new Map<string, { hear: (b: Uint8Array) => void; lanes: Lanes; extra: Set<WebSocket> }>();

const laneOf = (ws: WebSocket): Lane => ({
  open: () => ws.readyState === WebSocket.OPEN,
  waiting: () => ws.bufferedAmount,
  send: b => ws.send(b, { binary: true }),
});
const bytesOf = (d: unknown) =>
  Array.isArray(d) ? new Uint8Array(Buffer.concat(d)) : new Uint8Array(d as Buffer);

web.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x'),
    place = placeOf(req),
    n = perPlace.get(place) ?? 0;
  if (url.pathname !== '/play' || n >= MAX_EACH) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    perPlace.set(place, (perPlace.get(place) ?? 0) + 1);
    alive.add(ws);
    heard.set(ws, performance.now());
    ws.on('pong', () => heard.set(ws, performance.now()));
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      alive.delete(ws);
      const left = (perPlace.get(place) ?? 1) - 1;
      if (left) perPlace.set(place, left);
      else perPlace.delete(place);
    });
    const lane = url.searchParams.has('lane');
    if (lane) extraLane(ws);
    else player(ws);
  });
});
const alive = new Set<WebSocket>(),
  heard = new WeakMap<WebSocket, number>();
setInterval(() => {
  const now = performance.now();
  for (const ws of alive) {
    if (now - (heard.get(ws) ?? 0) > 12_000) ws.terminate();
    else ws.ping();
  }
}, 3000);

/** An allowance that refills, so nobody can swamp the server. */
function meter(perSecond: number) {
  let left = perSecond * 2,
    at = performance.now();
  return () => {
    const now = performance.now();
    left = Math.min(perSecond * 2, left + ((now - at) / 1000) * perSecond);
    at = now;
    return --left >= 0;
  };
}

function player(ws: WebSocket) {
  const lanes = new Lanes(),
    talk = meter(20),
    data = meter(300);
  lanes.add(laneOf(ws));
  let rtc: ReturnType<typeof openRtc> = null,
    token = '';
  const conn: Conn = {
    lanes,
    close: () => ws.close(),
    say: (m: ToClient) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      const text = JSON.stringify(m);
      if (text.length < 4000 || m.t !== 'start') return ws.send(text);
      // At once, not in the background, so nothing said later can overtake it.
      ws.send(Buffer.concat([Buffer.from([PACKED]), deflateRawSync(text)]));
    },
  };
  const me = rooms.connect(conn);
  const hear = (b: Uint8Array) => {
    if (!data() || b.length > 2000) return;
    try {
      me.play(b);
    } catch {
      /* damaged: as good as lost */
    }
  };
  ws.on('message', (d, binary) => {
    heard.set(ws, performance.now());
    if (binary) return hear(bytesOf(d));
    if (!talk()) return;
    let m: ToServer;
    try {
      m = JSON.parse(String(d));
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'rtc') return rtc?.signal(m);
    me.hear(m);
    if (m.t === 'hello' && !token && me.token()) {
      token = me.token()!;
      byToken.set(token, { hear, lanes, extra: new Set() });
      if (m.rtc)
        rtc = openRtc(
          s => conn.say({ t: 'rtc', ...s }),
          hear,
          lane => lanes.add(lane),
          lane => lanes.remove(lane),
        );
    }
  });
  ws.on('close', () => {
    me.gone();
    rtc?.close();
    const mine = byToken.get(token);
    if (mine?.lanes === lanes) byToken.delete(token);
    for (const x of mine?.lanes === lanes ? mine.extra : []) x.close();
  });
}
/** More connections for a player already here. The first message says whose, so the secret is never in an address. */
function extraLane(ws: WebSocket) {
  const timer = setTimeout(() => ws.terminate(), 5000);
  let whose: ReturnType<typeof byToken.get>;
  ws.on('message', (d, binary) => {
    heard.set(ws, performance.now());
    if (whose) return binary ? whose.hear(bytesOf(d)) : undefined;
    whose = binary ? undefined : byToken.get(String(d));
    clearTimeout(timer);
    if (!whose || whose.extra.size >= LANES - 1) return ws.terminate();
    const { lanes, extra } = whose,
      lane = laneOf(ws);
    extra.add(ws);
    lanes.add(lane);
    ws.on('close', () => {
      lanes.remove(lane);
      extra.delete(ws);
    });
  });
  ws.on('close', () => clearTimeout(timer));
}

// ------------------------------------------------------------------ time

// Timers on Windows are only good to 15 ms, so there it keeps asking whenever a match is on.
const exact = process.platform === 'win32';
function turn() {
  const next = rooms.run();
  if (next === Infinity) return void setTimeout(turn, 20);
  if (exact) return void setImmediate(turn);
  setTimeout(turn, Math.max(0, Math.floor(next - performance.now())));
}
turn();
setInterval(() => rooms.tend(), 250);

process.on('uncaughtException', e => console.error(e));
process.on('unhandledRejection', e => console.error(e));
const udp = await readyRtc();
web.listen(PORT, () =>
  console.log(`Leadfall server on ${PORT}${udp ? `, UDP on ${process.env.UDP_PORT}` : ''}`),
);
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => process.exit(0));
