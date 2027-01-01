import { giveNav, type NavGrid } from '../src/ai/nav';
import type { SKILLS } from '../src/ai/bot';
import { Host, type Link, type Start } from '../src/net/host';
import type { Arena } from '../src/sim/arena';
import { type MapId, MAPS } from '../src/sim/maps';
import { DT } from '../src/sim/config';
import type { Stats } from '../src/sim/stats';
import type { WorldOptions } from '../src/sim/world';

const STEP_MS = DT * 1000;

/** What the front of the server asks of the threads that play the matches. `id` is the match, `who` the player. */
export type ToPit =
  | {
      t: 'open';
      id: number;
      match: number;
      seed: number;
      rules: WorldOptions;
      skill: keyof typeof SKILLS;
      /** A hand-made map by name, or a new one with its `grid`. */
      arena: Arena | MapId;
      grid: NavGrid | null;
      /** Where everyone is, kept up to date for voice chat: x, y, z and alive, for each seat. */
      where: Float32Array;
    }
  | { t: 'join'; id: number; seat: number; who: number; back: boolean }
  | { t: 'leave'; id: number; seat: number }
  | { t: 'play'; id: number; seat: number; who: number; b: Uint8Array }
  | { t: 'loud'; id: number; seat: number }
  | { t: 'stats'; id: number; who: number }
  | { t: 'close'; id: number };
export type FromPit =
  | { t: 'start'; id: number; who: number; start: Start }
  | { t: 'snaps'; list: Snap[] }
  | { t: 'stats'; id: number; who: number; stats: Stats[] }
  | { t: 'end'; id: number; winner: number; stats: Stats[] }
  | { t: 'broke'; id: number }
  | { t: 'load'; load: number };
/** Match, player, snapshot number, and the snapshot. */
export type Snap = [id: number, who: number, n: number, b: Uint8Array];

interface Match {
  host: Host;
  due: number;
  where: Float32Array;
  who: number[];
}

/** Plays any number of matches, and knows nothing of rooms or sockets. Runs on a thread of its own, or in place for tests. */
export class Pit {
  matches = new Map<number, Match>();
  private snaps: Snap[] = [];
  private busy = 0;
  private since: number;

  constructor(
    private say: (m: FromPit) => void,
    private clock: () => number,
  ) {
    this.since = clock();
  }

  hear(m: ToPit) {
    const now = this.clock();
    if (m.t === 'open') {
      const arena = typeof m.arena === 'string' ? MAPS[m.arena] : m.arena;
      if (m.grid) giveNav(arena, m.grid);
      const { id } = m;
      this.matches.set(id, {
        host: new Host({
          match: m.match,
          seed: m.seed,
          rules: { ...m.rules, arena },
          skill: m.skill,
          onEnd: (winner, stats) => this.say({ t: 'end', id, winner, stats }),
        }),
        due: now,
        where: m.where,
        who: [],
      });
      return;
    }
    const g = this.matches.get(m.id);
    if (!g) return;
    switch (m.t) {
      case 'join':
        return this.join(m.id, g, m.seat, m.who, now, m.back);
      case 'leave':
        g.who[m.seat] = 0;
        return g.host.leave(m.seat);
      case 'play': {
        const { link } = g.host.seats[m.seat];
        if (link && g.who[m.seat] === m.who)
          try {
            g.host.receive(link, m.b, now);
          } catch {
            /* damaged: as good as lost */
          }
        return;
      }
      case 'loud':
        return g.host.loud(m.seat, 60);
      case 'stats':
        return this.say({ t: 'stats', id: m.id, who: m.who, stats: g.host.world.stats });
      case 'close':
        this.matches.delete(m.id);
    }
  }
  private join(id: number, g: Match, seat: number, who: number, now: number, back: boolean) {
    if (g.host.over) return;
    g.host.leave(seat);
    g.who[seat] = who;
    // What was meant for them before no longer makes sense.
    this.snaps = this.snaps.filter(s => s[0] !== id || s[1] !== who);
    const link: Link = g.host.join(
      seat,
      now,
      (n, b) => {
        this.snaps.push([id, who, n, b]);
        return true;
      },
      undefined,
      back,
    );
    this.say({ t: 'start', id, who, start: g.host.start(link) });
  }

  /** Plays every match up to now. Returns when the next one is due, or Infinity. */
  run() {
    const now = this.clock();
    let next = Infinity;
    for (const [id, g] of this.matches) {
      try {
        // Too far behind to make up: let that time go instead of falling further back.
        if (now - g.due > 250) g.due = now - STEP_MS;
        const from = g.due;
        while (g.due <= now && !g.host.over) {
          g.host.step(now);
          g.due += STEP_MS;
        }
        if (g.host.over) continue;
        if (g.due !== from) this.note(g);
        g.host.seats.forEach(({ link }, seat) => {
          if (link && g.host.adrift(link)) this.join(id, g, seat, g.who[seat], now, true);
        });
        next = Math.min(next, g.due);
      } catch (e) {
        // One broken match must not take the others down with it.
        console.error(JSON.stringify({ at: 'match', id, error: String((e as Error)?.stack ?? e) }));
        this.matches.delete(id);
        this.say({ t: 'broke', id });
      }
    }
    if (this.snaps.length) {
      this.say({ t: 'snaps', list: this.snaps });
      this.snaps = [];
    }
    const end = this.clock();
    this.busy += end - now;
    if (end - this.since > 1000) {
      this.say({ t: 'load', load: this.busy / (end - this.since) });
      this.busy = 0;
      this.since = end;
    }
    return next;
  }
  private note(g: Match) {
    g.host.world.players.forEach((p, i) => g.where.set([p.pos.x, p.pos.y, p.pos.z, p.alive ? 1 : 0], i * 4));
  }
}
