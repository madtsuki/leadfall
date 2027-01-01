import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Worker } from 'node:worker_threads';
import { deflateRawSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { Lanes, type Lane } from '../src/net/lanes';
import { LANES, PACKED, type ToClient, type ToServer } from '../src/net/protocol';
import { files } from './files';
import { log, meter, placeOf, readReport } from './guard';
import { Threads } from './pool';
import { type Conn, type MapMaker, type Plan, Rooms } from './rooms';
import { openRtc, readyRtc } from './rtc';
import { keepTime } from './time';

const PORT = Number(process.env.PORT) || 8787;

// ------------------------------------------------------------------ maps, on another thread

let jobs = 0;
const waiting = new Map<number, { ok: (p: Plan) => void; no: (e: Error) => void }>();
let mapper: Worker | null = null;
function thread() {
  if (mapper) return mapper;
  const w = new Worker(new URL(/* @vite-ignore */ './mapper.js', import.meta.url));
  const fail = (e: Error) => {
    if (mapper === w) mapper = null;
    for (const j of waiting.values()) j.no(e);
    waiting.clear();
  };
  w.on('message', (m: { id: number; error?: string } & Partial<Plan>) => {
    const j = waiting.get(m.id);
    waiting.delete(m.id);
    if (!m.arena) return j?.no(new Error(m.error));
    j?.ok({ arena: m.arena, grid: m.grid! });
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

const pool = new Threads(),
  rooms = new Rooms(makeMap, () => performance.now(), pool);

// ------------------------------------------------------------------ the game's own files, if they are here

const serve = files(process.env.STATIC ?? 'dist');
/** Crash reports taken from everyone together. */
const reports = meter(0.5, 30);
const web = createServer((req, res) => {
  let path = '/';
  try {
    path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  } catch {
    /* treat it as the front page */
  }
  if (path === '/health') {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    return res.end(JSON.stringify(health()));
  }
  if (path === '/report' && req.method === 'POST') return report(req, res);
  serve(path, req, res).catch(() => res.destroy());
});
web.headersTimeout = 10_000;
web.requestTimeout = 15_000;

function health() {
  return {
    ok: true,
    closing: rooms.closing,
    players: rooms.people,
    rooms: rooms.rooms.size,
    matches: rooms.live,
    // How busy the threads that play matches are, from 0 to 1. New matches are refused at 0.6.
    load: +pool.load().toFixed(3),
    threads: pool.count,
    memoryMB: Math.round(process.memoryUsage().rss / 1e6),
    upSeconds: Math.round(process.uptime()),
  };
}
function report(req: IncomingMessage, res: ServerResponse) {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', (d: string) => {
    text += d;
    if (text.length > 4000) req.destroy();
  });
  req.on('error', () => {});
  req.on('end', () => {
    res.statusCode = 204;
    res.end();
    const r = readReport(text);
    if (r && reports()) log('player-crash', r);
  });
}

// ------------------------------------------------------------------ connections

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });
const perPlace = new Map<string, number>();
const MAX_EACH = Number(process.env.MAX_PER_IP) || 240;
/** Sites whose pages may connect, such as https://example.com. Any, unless set. */
const ORIGINS = (process.env.ALLOWED_ORIGINS ?? '')
  .split(',')
  .map(o => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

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
    place = placeOf(req.socket.remoteAddress ?? '', String(req.headers['x-forwarded-for'] ?? '')),
    n = perPlace.get(place) ?? 0;
  if (url.pathname !== '/play' || n >= MAX_EACH) return socket.destroy();
  if (ORIGINS.length && !ORIGINS.includes(req.headers.origin ?? '')) return socket.destroy();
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
    else player(ws, place);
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

function player(ws: WebSocket, place: string) {
  const lanes = new Lanes(),
    talk = meter(20),
    data = meter(300);
  lanes.add(laneOf(ws));
  let rtc: ReturnType<typeof openRtc> = null,
    token = '';
  const conn: Conn = {
    lanes,
    place,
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

keepTime(() => rooms.run());
setInterval(() => rooms.tend(), 250);
// Something to look back at when a host says it was slow.
setInterval(() => rooms.people && log('load', health()), 60_000);

process.on('uncaughtException', e => log('crash', { error: String(e.stack ?? e) }));
process.on('unhandledRejection', e => log('crash', { error: String((e as Error)?.stack ?? e) }));
const udp = await readyRtc();
web.listen(PORT, () => log('ready', { port: PORT, udp: udp ? process.env.UDP_PORT : undefined }));

/**
 * A host stops the old server when a new one is up. Matches being played get to finish, for as long as the host allows
 * before it cuts the power: Railway says how long in its own setting.
 */
const host = Number(process.env.RAILWAY_DEPLOYMENT_DRAINING_SECONDS),
  patience = Number(process.env.DRAIN_SECONDS) || (host > 5 ? host - 3 : 600);
process.on('SIGTERM', () => {
  if (rooms.closing) return;
  log('closing', { matches: rooms.live, patience });
  rooms.close();
  const end = performance.now() + patience * 1000;
  setInterval(() => {
    if (rooms.people && performance.now() < end) return;
    rooms.goodbye();
    // A moment for the last words to get out.
    setTimeout(() => process.exit(0), 300);
  }, 250);
});
process.on('SIGINT', () => process.exit(0));
