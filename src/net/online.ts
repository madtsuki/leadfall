import type { Recap } from '../sim/recap';
import type { Stats } from '../sim/stats';
import { Client } from './client';
import { type Lane, Lanes } from './lanes';
import {
  cleanChat,
  cleanName,
  LANES,
  type Look,
  type MatchOptions,
  PACKED,
  type Problem,
  readLook,
  type RoomState,
  type Seated,
  type ToClient,
  type ToServer,
  VERSION,
} from './protocol';
import type { About, Clip } from './reel';
import { VOICE } from './voice';

/** Where the match server is. Set VITE_SERVER_URL when building for a site that doesn't run it itself. */
export const SERVER: string =
  import.meta.env.VITE_SERVER_URL ||
  (import.meta.env.DEV
    ? 'ws://localhost:8787'
    : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);

export type Trouble = Problem | 'unreachable' | 'lost';
interface Hooks {
  room: (r: RoomState | null) => void;
  start: (c: Client, seats: Seated[], options: MatchOptions) => void;
  seats: (seats: Seated[]) => void;
  stats: (list: Stats[]) => void;
  end: (winner: number, stats: Stats[], next: number, recap?: Recap[]) => void;
  /** The best play of the match, and whose best moments can be asked for. */
  plays: (best: Clip | null, all: About[]) => void;
  moment: (clip: Clip) => void;
  /** True while a dropped connection is being brought back. */
  lost: (now: boolean) => void;
  /** The server stops once this match is over. */
  closing: () => void;
  problem: (p: Trouble) => void;
  voice: (b: Uint8Array) => void;
  /** Somebody in the room wrote something, you included. */
  chat: (id: number, text: string) => void;
  /** You wrote too much at once, and the last of it went nowhere. */
  slow: () => void;
}

/** How long a dropped connection is retried before giving up. The server keeps your place about as long. */
const GIVE_UP = 45_000,
  /** How long the server may take to answer a new connection. */
  ANSWER = 8000,
  /** A match that says nothing for this long is as good as gone. */
  MATCH_QUIET = 4000,
  /** The same outside a match, where the server only says something every 3 seconds. */
  QUIET = 10_000,
  LOOK = 1000;
const DECODE = new TextDecoder();

/** The connection to the match server: opening it, keeping it, and getting it back. */
export class Online {
  client: Client | null = null;
  /** Goes with the first message, so the server's part in connecting can be timed with the page's. */
  trace?: Record<string, string>;
  room: RoomState | null = null;
  private ws: WebSocket | null = null;
  private extra = new Set<WebSocket>();
  private pc: RTCPeerConnection | null = null;
  private lanes = new Lanes();
  private token = '';
  private wanted = false;
  private failedAt = 0;
  private tries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private slow?: ReturnType<typeof setTimeout>;
  private looking?: ReturnType<typeof setInterval>;
  private lookedAt = 0;
  /** When the server last answered a new connection or started a match, and when it last said anything. */
  private freshAt = 0;
  private heardAt = 0;
  /** Whether this server sends beats, without which silence outside a match means nothing. */
  private beats = false;
  /** The match has ended, so nothing more is coming from it. */
  private over = false;
  private who: { name: string; look: Look } = { name: '', look: readLook(undefined) };
  private ready: { ok: () => void; no: () => void } | null = null;
  /** Messages are handled one after another, though unpacking one takes a moment. */
  private line: Promise<void> = Promise.resolve();

  constructor(private on: Hooks) {
    // No point in sitting out the wait once the network is back.
    globalThis.addEventListener?.('online', () => {
      if (this.wanted && !this.ws) this.dial();
    });
  }

  /** Connects if need be. Resolves once the server has answered. */
  open(name: string, look: Look) {
    this.who = { name, look };
    if (this.ws?.readyState === WebSocket.OPEN && this.token && !this.ready) return Promise.resolve();
    this.close();
    this.wanted = true;
    this.failedAt = 0;
    this.tries = 0;
    this.lookedAt = performance.now();
    this.looking = setInterval(() => this.look(), LOOK);
    return new Promise<void>((ok, no) => {
      this.ready = { ok, no };
      this.dial();
    });
  }
  /** Leaves for good. */
  close() {
    this.wanted = false;
    clearInterval(this.looking);
    this.ready = null;
    this.token = '';
    this.client = null;
    this.room = null;
    this.drop();
  }
  /** Whether there was a connection to say it on. */
  say(m: ToServer) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  private drop() {
    clearTimeout(this.timer);
    clearTimeout(this.slow);
    this.held = [];
    const ws = this.ws;
    this.ws = null;
    ws?.close();
    for (const x of this.extra) x.close();
    this.extra.clear();
    this.pc?.close();
    this.pc = null;
    this.lanes = new Lanes();
  }
  private socket() {
    const ws = new WebSocket(`${SERVER.replace(/\/+$/, '')}/play`);
    ws.binaryType = 'arraybuffer';
    return ws;
  }
  private laneOf(ws: WebSocket): Lane {
    return {
      open: () => ws.readyState === WebSocket.OPEN,
      waiting: () => ws.bufferedAmount,
      send: b => ws.send(b as Uint8Array<ArrayBuffer>),
    };
  }

  private dial() {
    this.drop();
    let ws: WebSocket;
    try {
      ws = this.socket();
    } catch {
      return this.failed();
    }
    this.ws = ws;
    // Called off by its answer: one that opens and then says nothing is no use either.
    this.slow = setTimeout(() => ws === this.ws && this.failed(), ANSWER);
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.lanes.add(this.laneOf(ws));
      this.say({
        t: 'hello',
        v: VERSION,
        ...this.who,
        token: this.token || undefined,
        rtc: typeof RTCPeerConnection !== 'undefined',
        trace: this.trace,
      });
    };
    ws.onmessage = e => {
      if (ws !== this.ws) return;
      this.heardAt = performance.now();
      if (typeof e.data === 'string') return this.queue(() => this.hear(JSON.parse(e.data) as ToClient));
      const b = new Uint8Array(e.data as ArrayBuffer);
      if (b[0] !== PACKED) return this.game(b);
      this.queue(async () => {
        const text = await unpack(b.subarray(1));
        // It may have dropped meanwhile.
        if (ws === this.ws) this.hear(JSON.parse(text) as ToClient);
      });
    };
    ws.onclose = () => {
      if (ws === this.ws) this.failed();
    };
  }
  private queue(f: () => void | Promise<void>) {
    const ws = this.ws;
    this.line = this.line.then(() => (ws === this.ws ? f() : undefined)).catch(e => console.error(e));
  }
  private failed() {
    this.drop();
    if (!this.wanted) return;
    const now = performance.now();
    this.failedAt ||= now;
    const first = !!this.ready;
    if (first ? this.tries >= 1 : !this.room || now - this.failedAt > GIVE_UP) {
      const { ready } = this;
      this.close();
      this.on.lost(false);
      if (ready) ready.no();
      else this.on.problem('lost');
      return;
    }
    if (!first) this.on.lost(true);
    this.timer = setTimeout(() => this.dial(), Math.min(3000, 250 * 2 ** this.tries++));
  }

  private game(b: Uint8Array) {
    if (b[0] === VOICE) return this.on.voice(b);
    try {
      this.client?.receive(b, performance.now());
    } catch {
      /* damaged: as good as lost */
    }
  }
  private hear(m: ToClient) {
    switch (m.t) {
      case 'hi': {
        const back = !!this.failedAt && !this.ready;
        clearTimeout(this.slow);
        this.freshAt = performance.now();
        this.beats = false;
        this.resumed = back;
        this.token = m.token;
        this.failedAt = 0;
        this.tries = 0;
        for (let i = 1; i < LANES; i++) this.addLane();
        if (this.chat) this.say(JSON.parse(this.chat) as ToServer);
        this.ready?.ok();
        this.ready = null;
        this.on.lost(false);
        // The place was given up, or the server started afresh.
        if (back && !m.back && this.room) {
          this.close();
          this.on.problem('lost');
        }
        return;
      }
      case 'room':
        if (m.room) for (const p of m.room.players) p.name = cleanName(p.name);
        // Gone, or back with the party: either way that match goes on without you.
        if (!m.room || (this.room?.open && !m.room.open)) this.client = null;
        this.room = m.room;
        // The match you dropped out of fell through meanwhile. Had it ended, that would have been said first.
        if (this.resumed && this.client && !this.over && m.room?.phase === 'lobby') {
          this.client = null;
          this.on.problem('buildFailed');
        }
        this.resumed = false;
        return this.on.room(m.room);
      case 'start': {
        const c = new Client(m.start, (id, b, now) => {
          this.lanes.got(k => c.arrived(k));
          this.lanes.send(id, b, now, c.net.ping * 1.25 + 25);
        });
        this.lanes.clear();
        this.client = c;
        this.over = false;
        this.freshAt = performance.now();
        return this.on.start(c, tidy(m.seats), m.options);
      }
      case 'seats':
        return this.on.seats(tidy(m.seats));
      case 'stats':
        return this.on.stats(m.stats);
      case 'chat':
        return this.on.chat(m.id, cleanChat(m.text));
      case 'slow':
        return this.on.slow();
      case 'beat':
        this.beats = true;
        return;
      case 'end':
        this.over = true;
        return this.on.end(m.winner, m.stats, m.next, m.recap);
      case 'plays':
        return this.on.plays(m.best, m.all);
      case 'moment':
        return this.on.moment(m.clip);
      case 'closing':
        return this.on.closing();
      case 'problem':
        if (m.what === 'replaced' || m.what === 'version' || m.what === 'name' || m.what === 'restarted')
          this.close();
        return this.on.problem(m.what);
      case 'rtc':
        return void this.rtc(m).catch(() => {
          /* this player stays on WebSocket */
        });
    }
  }

  /** Another WebSocket for the same player, replaced if it drops. */
  private addLane() {
    const main = this.ws,
      { token } = this;
    if (!main) return;
    const ws = new WebSocket(`${SERVER.replace(/\/+$/, '')}/play?lane`);
    ws.binaryType = 'arraybuffer';
    this.extra.add(ws);
    const lane = this.laneOf(ws),
      { lanes } = this;
    ws.onopen = () => {
      ws.send(token);
      lanes.add(lane);
    };
    ws.onmessage = e => main === this.ws && typeof e.data !== 'string' && this.game(new Uint8Array(e.data));
    ws.onclose = () => {
      lanes.remove(lane);
      this.extra.delete(ws);
      if (main === this.ws) setTimeout(() => main === this.ws && this.addLane(), 2000);
    };
  }
  private async rtc(m: Extract<ToClient, { t: 'rtc' }>) {
    if (m.sdp) {
      this.pc?.close();
      const pc = (this.pc = new RTCPeerConnection()),
        { lanes } = this;
      pc.onicecandidate = e =>
        e.candidate &&
        this.say({ t: 'rtc', candidate: e.candidate.candidate, mid: e.candidate.sdpMid ?? '0' });
      pc.ondatachannel = ({ channel }) => {
        channel.binaryType = 'arraybuffer';
        const lane: Lane = {
          first: true,
          open: () => channel.readyState === 'open',
          waiting: () => 0,
          send: b => channel.bufferedAmount < 8000 && channel.send(b as Uint8Array<ArrayBuffer>),
        };
        lanes.add(lane);
        channel.onmessage = e => pc === this.pc && this.game(new Uint8Array(e.data as ArrayBuffer));
        channel.onclose = () => lanes.remove(lane);
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: m.sdp });
      await pc.setLocalDescription(await pc.createAnswer());
      this.say({ t: 'rtc', type: 'answer', sdp: pc.localDescription!.sdp });
      for (const c of this.held.splice(0)) await pc.addIceCandidate(c);
    } else if (m.candidate) {
      const c = { candidate: m.candidate, sdpMid: m.mid };
      if (this.pc?.remoteDescription) await this.pc.addIceCandidate(c);
      else this.held.push(c);
    }
  }
  private resumed = false;
  private held: RTCIceCandidateInit[] = [];

  /** Whether you take part in voice chat, and who you don't want to hear. Kept, and said again after a drop. */
  voice(on: boolean, mute: number[]) {
    const next = JSON.stringify({ t: 'voice', on, mute });
    if (next === this.chat) return;
    this.chat = next;
    if (this.token && !this.ready) this.say(JSON.parse(next) as ToServer);
  }
  private chat = '';
  speak(b: Uint8Array) {
    this.lanes.loose(b, performance.now());
  }

  /** A connection can die without a word. Silence where there should be some news is how that shows. */
  private look() {
    const now = performance.now(),
      slept = now - this.lookedAt > LOOK * 3;
    this.lookedAt = now;
    // After the page was asleep or busy, what arrived meanwhile gets its turn first. Before `hi`, `slow` keeps watch.
    if (slept || !this.ws || this.failedAt || this.ready) return;
    const since = (at: number) => now - Math.max(at, this.freshAt),
      playing = this.client && !this.over && this.room?.phase === 'playing';
    if (
      (playing && since(now - this.client!.quiet(now)) > MATCH_QUIET) ||
      (this.beats && since(this.heardAt) > QUIET)
    )
      this.failed();
  }
  /** How game traffic is travelling right now. */
  get by(): 'udp' | 'ws' {
    return this.lanes.fast(performance.now()) ? 'udp' : 'ws';
  }
}

const tidy = (list: Seated[]) =>
  list.map(s => ({
    id: s.id,
    name: s.name === null ? null : cleanName(s.name),
    look: s.look && readLook(s.look as unknown as Record<string, unknown>),
  }));
async function unpack(b: Uint8Array) {
  const s = new Blob([b as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  return DECODE.decode(await new Response(s).arrayBuffer());
}
