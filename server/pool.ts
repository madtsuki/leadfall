import { availableParallelism } from 'node:os';
import { Worker } from 'node:worker_threads';
import { type FromPit, Pit, type ToPit } from './pit';

/** Somewhere matches are played. */
export interface Ring {
  send: (m: ToPit) => void;
  /** Share of its time spent playing, from 0 to 1. */
  load: number;
}
export interface Pool {
  /** The least busy ring with room for another match of this many players, or null when the server is full. */
  pick: (players: number) => Ring | null;
  /** Plays what is due, for rings that don't do it by themselves. Returns when the next step is. */
  run: () => number;
  load: () => number;
  hear: (m: FromPit, from: Ring) => void;
}

/** Everything in this thread, by the caller's clock: for tests. */
export class OnePool implements Pool {
  hear: Pool['hear'] = () => {};
  readonly pit: Pit;
  private ring: Ring;
  constructor(clock: () => number) {
    this.pit = new Pit(m => this.hear(JSON.parse(JSON.stringify(m, packed), unpacked), this.ring), clock);
    this.ring = { load: 0, send: m => this.pit.hear(m) };
  }
  pick() {
    return this.ring;
  }
  run() {
    return this.pit.run();
  }
  load() {
    return this.ring.load;
  }
}
const packed = (_: string, v: unknown) => (v instanceof Uint8Array ? { bytes: [...v] } : v);
const unpacked = (_: string, v: { bytes?: number[] } | null) =>
  v && typeof v === 'object' && Array.isArray(v.bytes) ? Uint8Array.from(v.bytes) : v;

/** Above this a thread takes no more matches, so the ones it has never slow down. */
const FULL = 0.6;
/** How much of a thread a match is counted as until it has been measured, for each player in it. */
const GUESS = 0.0025;

/** Spreads matches over the processor's cores. A new thread is only started when the others are getting busy. */
export class Threads implements Pool {
  hear: Pool['hear'] = () => {};
  private rings: (Ring & { new: { cost: number; at: number }[]; matches: Set<number> })[] = [];
  constructor(
    private most = Number(process.env.MATCH_THREADS) ||
      (process.platform === 'win32' ? 2 : Math.min(8, Math.max(1, availableParallelism() - 1))),
  ) {}

  private busy(r: Threads['rings'][number]) {
    const now = performance.now();
    r.new = r.new.filter(n => now - n.at < 3000);
    return r.load + r.new.reduce((n, q) => n + q.cost, 0);
  }
  pick(players: number) {
    const cost = players * GUESS;
    let best = [...this.rings].sort((a, b) => this.busy(a) - this.busy(b))[0];
    if ((!best || this.busy(best) > FULL / 2) && this.rings.length < this.most) best = this.start();
    if (!best || this.busy(best) + cost > FULL) return null;
    best.new.push({ cost, at: performance.now() });
    return best;
  }
  run() {
    return Infinity;
  }
  load() {
    return this.rings.length < this.most
      ? this.rings.reduce((n, r) => n + r.load, 0) / this.most
      : Math.min(...this.rings.map(r => r.load));
  }

  /** Threads running. */
  get count() {
    return this.rings.length;
  }

  private start() {
    const w = new Worker(new URL(/* @vite-ignore */ './pitThread.js', import.meta.url)),
      ring: Threads['rings'][number] = {
        load: 0,
        new: [],
        matches: new Set(),
        send: m => {
          if (m.t === 'open') ring.matches.add(m.id);
          if (m.t === 'close') ring.matches.delete(m.id);
          w.postMessage(m);
        },
      };
    w.on('message', (m: FromPit) => {
      if (m.t === 'load') ring.load = m.load;
      else this.hear(m, ring);
    });
    w.on('error', e => console.error(JSON.stringify({ at: 'thread', error: String(e.stack ?? e) })));
    // Whatever it was playing is over. The next match starts a new one.
    w.on('exit', () => {
      this.rings = this.rings.filter(r => r !== ring);
      for (const id of ring.matches) this.hear({ t: 'broke', id }, ring);
    });
    this.rings.push(ring);
    return ring;
  }
}
