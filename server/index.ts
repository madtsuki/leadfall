import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { deflateRawSync } from 'node:zlib';
import { WebSocket, WebSocketServer } from 'ws';
import { Lanes, type Lane } from '../src/net/lanes';
import { LANES, PACKED, type ToClient, type ToServer } from '../src/net/protocol';
import { ConfigError, readConfig } from './config';
import { files } from './files';
import { meter, placeOf, readReport } from './guard';
import { makeLog } from './log';
import { mapThread } from './maps';
import { Threads } from './pool';
import { type Conn, Rooms } from './rooms';
import { readyRtc, type Rtc } from './rtc';
import { Tally } from './tally';
import { asPartOf, count, endTelemetry, gauge, startTelemetry, watched } from './telemetry';
import { keepTime } from './time';

const config = settings(),
  log = watched(makeLog(config.logLevel));
await startTelemetry(config.sentry, () => rooms.people > 0);
const pool = new Threads(config.matchThreads, log),
  rooms = new Rooms(mapThread(), () => performance.now(), pool, config.rooms, log),
  openRtc = await readyRtc(config.udp, log);

/** Nothing can be done with settings that make no sense, so they are said and that is all. */
function settings() {
  try {
    return readConfig(process.env);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    makeLog('error').error('bad settings', { problems: e.problems });
    process.exit(1);
  }
}

// ------------------------------------------------------------------ the game's own files, if they are here

const serve = files(config.staticDir);
/** Crash reports taken from everyone together. */
const reports = meter(0.5, 30);
/** What a request asks for. An address that makes no sense counts as the front page. */
function asked(req: IncomingMessage) {
  try {
    const { pathname, searchParams } = new URL(req.url ?? '/', 'http://x');
    return { path: decodeURIComponent(pathname), search: searchParams };
  } catch {
    return { path: '/', search: new URLSearchParams() };
  }
}
const web = createServer((req, res) => {
  const { path } = asked(req);
  if (path === '/health') {
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    return res.end(JSON.stringify(health()));
  }
  if (path === '/report' && req.method === 'POST') return report(req, res);
  serve(path, req, res).catch(error => {
    log.error('file not served', { path, error });
    res.destroy();
  });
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
    if (r && reports()) log.warn('player crash', r);
  });
}

// ------------------------------------------------------------------ connections

const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });
const perPlace = new Tally();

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
  const { path, search } = asked(req),
    { origin = '' } = req.headers,
    place = placeOf(
      req.socket.remoteAddress ?? '',
      String(req.headers['x-forwarded-for'] ?? ''),
      config.trustProxy,
    );
  const refuse = (why: string, details?: object) => {
    log.debug('connection refused', { why, ...details });
    count('connection.refused', { why });
    socket.destroy();
  };
  if (path !== '/play') return refuse('path', { path });
  if (perPlace.of(place) >= config.maxPerIp) return refuse('too many from one address');
  if (config.allowedOrigins.length && !config.allowedOrigins.includes(origin))
    return refuse('origin', { origin });
  wss.handleUpgrade(req, socket, head, ws => {
    perPlace.add(place);
    alive.add(ws);
    const hear = () => heard.set(ws, performance.now());
    hear();
    ws.on('pong', hear);
    ws.on('message', hear);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      alive.delete(ws);
      perPlace.drop(place);
    });
    if (search.has('lane')) extraLane(ws);
    else player(ws, place);
  });
});
const alive = new Set<WebSocket>(),
  heard = new WeakMap<WebSocket, number>(),
  beats = new Map<WebSocket, () => void>();
setInterval(() => {
  const now = performance.now();
  for (const ws of alive) {
    if (now - (heard.get(ws) ?? 0) > 12_000) ws.terminate();
    else ws.ping();
  }
  // A page can't see pings, so it is told in words that the connection works.
  for (const say of beats.values()) say();
}, 3000);

/** What goes to a whole room is packed once. */
const packed = new WeakMap<ToClient, string | Buffer>();
/** At once, not in the background, so nothing said later can overtake it. */
function pack(m: ToClient) {
  let out = packed.get(m);
  if (out) return out;
  const text = JSON.stringify(m);
  out = text.length < 4000 ? text : Buffer.concat([Buffer.from([PACKED]), deflateRawSync(text)]);
  packed.set(m, out);
  return out;
}

function player(ws: WebSocket, place: string) {
  const lanes = new Lanes(),
    talk = meter(20),
    data = meter(300);
  lanes.add(laneOf(ws));
  let rtc: Rtc | null = null,
    token = '';
  const conn: Conn = {
    lanes,
    place,
    close: () => ws.close(),
    say: (m: ToClient) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (m.t !== 'start' && m.t !== 'plays' && m.t !== 'moment') return ws.send(JSON.stringify(m));
      ws.send(pack(m));
    },
  };
  const me = rooms.connect(conn),
    extra = new Set<WebSocket>();
  beats.set(ws, () => me.token() && conn.say({ t: 'beat' }));
  const hear = (b: Uint8Array) => {
    if (!data() || b.length > 2000) return;
    try {
      me.play(b);
    } catch {
      /* damaged: as good as lost */
    }
  };
  ws.on('message', (d, binary) => {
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
    if (m.t === 'hello') asPartOf(m.trace, 'player hello', () => me.hear(m));
    else me.hear(m);
    if (m.t === 'hello' && !token && me.token()) {
      token = me.token()!;
      byToken.set(token, { hear, lanes, extra });
      if (m.rtc && openRtc)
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
    beats.delete(ws);
    // The same player may be back on a new connection already, which keeps its own.
    if (byToken.get(token)?.lanes === lanes) byToken.delete(token);
    for (const x of extra) x.close();
  });
}
/** More connections for a player already here. The first message says whose, so the secret is never in an address. */
function extraLane(ws: WebSocket) {
  const timer = setTimeout(() => ws.terminate(), 5000);
  let whose: ReturnType<typeof byToken.get>;
  ws.on('message', (d, binary) => {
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
setInterval(() => rooms.people && log.info('load', health()), 60_000);
setInterval(() => {
  const { players, rooms: open, matches, load, threads } = health();
  for (const [name, n] of Object.entries({ players, rooms: open, matches, load, threads }))
    gauge(`server.${name}`, n);
}, 15_000);

// One player's bad luck must not end everyone else's match, so it carries on.
for (const sort of ['uncaughtException', 'unhandledRejection'])
  process.on(sort, error => log.error('crash', { error }));
web.on('error', error => {
  // Such as a port already in use. Without it there is no server.
  log.error('web server failed', { error });
  void endTelemetry().finally(() => process.exit(1));
});
web.listen(config.port, () =>
  log.info('ready', {
    ...config,
    sentry: config.sentry && { ...config.sentry, dsn: undefined },
    // As they turned out, which may not be as they were set.
    port: (web.address() as AddressInfo).port,
    udp: openRtc ? config.udp : null,
  }),
);

/** A host stops the old server when a new one is up. Matches being played get to finish, for as long as it allows. */
process.on('SIGTERM', () => {
  if (rooms.closing) return;
  log.info('closing', { matches: rooms.live, drainSeconds: config.drainSeconds });
  rooms.close();
  const end = performance.now() + config.drainSeconds * 1000;
  const done = setInterval(() => {
    if (rooms.people && performance.now() < end) return;
    clearInterval(done);
    log.info('closed', { playersLeft: rooms.people });
    rooms.goodbye();
    // A moment for the last words to get out.
    setTimeout(() => void endTelemetry().finally(() => process.exit(0)), 300);
  }, 250);
});
process.on('SIGINT', () => process.exit(0));
