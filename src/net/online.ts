import type { Stats } from '../sim/stats';
import { Client } from './client';
import { type Lane, Lanes } from './lanes';
import {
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
  end: (winner: number, stats: Stats[], next: number) => void;
  /** True while a dropped connection is being brought back. */
  lost: (now: boolean) => void;
  /** The server stops once this match is over. */
  closing: () => void;
  problem: (p: Trouble) => void;
  voice: (b: Uint8Array) => void;
}

/** How long a dropped connection is retried before giving up. The server keeps your place about as long. */
const GIVE_UP = 45_000;
const DECODE = new TextDecoder();

/** The connection to the match server: opening it, keeping it, and getting it back. */
export class Online {
  client: Client | null = null;
  room: RoomState | null = null;
  private ws: WebSocket | null = null;
  private extra = new Set<WebSocket>();
  private pc: RTCPeerConnection | null = null;
  private lanes = new Lanes();
  private token = '';
  private wanted = false;
  private failedAt = 0;
  private tries = 0;
  private timer = 0;
  private who: { name: string; look: Look } = { name: '', look: readLook(undefined) };
  private ready: { ok: () => void; no: () => void } | null = null;
  /** Messages are handled one after another, though unpacking one takes a moment. */
  private line: Promise<void> = Promise.resolve();

  constructor(private on: Hooks) {}

  /** Connects if need be. Resolves once the server has answered. */
  open(name: string, look: Look) {
    this.who = { name, look };
    if (this.ws?.readyState === WebSocket.OPEN && this.token && !this.ready) return Promise.resolve();
    this.close();
    this.wanted = true;
    this.failedAt = 0;
    this.tries = 0;
    return new Promise<void>((ok, no) => {
      this.ready = { ok, no };
      this.dial();
    });
  }
  /** Leaves for good. */
  close() {
    this.wanted = false;
    clearTimeout(this.timer);
    this.ready = null;
    this.token = '';
    this.client = null;
    this.room = null;
    this.drop();
  }
  say(m: ToServer) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  private drop() {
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
    const slow = setTimeout(() => ws === this.ws && ws.readyState !== WebSocket.OPEN && this.failed(), 6000);
    ws.onopen = () => {
      clearTimeout(slow);
      if (ws !== this.ws) return;
      this.lanes.add(this.laneOf(ws));
      this.say({
        t: 'hello',
        v: VERSION,
        ...this.who,
        token: this.token || undefined,
        rtc: typeof RTCPeerConnection !== 'undefined',
      });
    };
    ws.onmessage = e => {
      if (ws !== this.ws) return;
      if (typeof e.data === 'string') return this.queue(() => this.hear(JSON.parse(e.data) as ToClient));
      const b = new Uint8Array(e.data as ArrayBuffer);
      if (b[0] !== PACKED) return this.game(b);
      this.queue(async () => this.hear(JSON.parse(await unpack(b.subarray(1))) as ToClient));
    };
    ws.onclose = () => {
      clearTimeout(slow);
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
    this.timer = window.setTimeout(() => this.dial(), Math.min(3000, 250 * 2 ** this.tries++));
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
        this.room = m.room;
        if (!m.room) this.client = null;
        return this.on.room(m.room);
      case 'start': {
        const c = new Client(m.start, (id, b, now) => {
          this.lanes.got(k => c.arrived(k));
          this.lanes.send(id, b, now, c.net.ping * 1.25 + 25);
        });
        this.lanes.clear();
        this.client = c;
        return this.on.start(c, tidy(m.seats), m.options);
      }
      case 'seats':
        return this.on.seats(tidy(m.seats));
      case 'stats':
        return this.on.stats(m.stats);
      case 'end':
        return this.on.end(m.winner, m.stats, m.next);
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

  /** Called often during a match: a connection that says nothing at all is as good as gone. */
  watch(now: number) {
    if (this.client && this.ws && this.client.quiet(now) > 4000 && this.client.net.snaps) this.failed();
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
