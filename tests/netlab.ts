import { Bot, dealStyles, SKILLS } from '../src/ai/bot';
import { Client } from '../src/net/client';
import { type Frame, poseAt } from '../src/net/frame';
import { Host, type Link } from '../src/net/host';
import { Lanes } from '../src/net/lanes';
import { DT } from '../src/sim/config';
import { raycast } from '../src/sim/arena';
import { dist, norm, rng, sub, v3 } from '../src/sim/math';
import { emptyInput, eyeOf, type Input, type WorldOptions } from '../src/sim/world';

/** What a connection is like, one way. Times in ms, loss from 0 to 1. */
export interface Weather {
  delay: number;
  jitter?: number;
  loss?: number;
  /** Several packets in a row go missing at a time. */
  burst?: number;
  kind: 'udp' | 'tcp';
  /** Separate connections, for tcp. */
  lanes?: number;
}

/** A pretend network. TCP never loses anything, but what follows a lost packet waits until it has been sent again. */
class Pipe {
  private due: { at: number; b: Uint8Array }[] = [];
  private last: number[] = [];
  private bad = 0;
  cut = false;
  bytes = 0;
  constructor(
    private w: Weather,
    private rand: () => number,
  ) {}
  send(b: Uint8Array, now: number, lane = 0) {
    const w = this.w;
    this.bytes += b.length + (w.kind === 'udp' ? 65 : 46);
    if (this.cut && w.kind === 'udp') return;
    if (this.bad > 0) this.bad--;
    else if (this.rand() < (w.loss ?? 0) / (w.burst ?? 1)) this.bad = w.burst ?? 1;
    let at = now + w.delay + this.rand() ** 3 * (w.jitter ?? 0);
    if (this.bad > 0) {
      if (w.kind === 'udp') return;
      // Noticed once a later packet on this connection gets through, then sent again.
      at += w.delay * 2.5 + (w.lanes ?? 1) * 16.7;
    }
    if (w.kind === 'tcp') this.last[lane] = at = Math.max(at, this.last[lane] ?? 0);
    this.due.push({ at, b });
  }
  take(now: number) {
    if (this.cut) return [];
    const out = this.due.filter(d => d.at <= now).sort((a, b) => a.at - b.at);
    this.due = this.due.filter(d => d.at > now);
    return out.map(d => d.b);
  }
}

export interface Seat {
  client: Client;
  link: Link;
  up: Pipe;
  down: Pipe;
  id: number;
  bot: Bot;
  clock: (t: number) => number;
  /** Distance between where others were shown and where they really were. */
  wrong: number[];
  /** How far behind the server others were shown, ms. */
  behind: number[];
  /** Moments someone was kept from this player, moments they weren't, and moments they shouldn't have been. */
  unseen: number;
  shownN: number;
  missed: number;
  /** Frame-to-frame jumps of others beyond their own movement. */
  jerks: number[];
  events: Record<string, number>;
  drive?: (c: Client, step: number) => Input;
}

export interface LabOptions {
  rules: WorldOptions;
  people: number[];
  weather: Weather | ((i: number) => Weather);
  seed?: number;
  skill?: keyof typeof SKILLS;
  drive?: (c: Client, step: number) => Input;
}

/** A whole match in one place: the server, its players' machines and the network between them, at any speed. */
export class Lab {
  host: Host;
  seats: Seat[] = [];
  t = 0; // ms
  steps = 0;
  private settled: { mine: number; theirs: number; at: number }[] = [];
  cpu = 0;
  private rand;
  constructor(private o: LabOptions) {
    const seed = o.seed ?? 1;
    this.rand = rng(seed + 99);
    this.host = new Host({ match: 3, seed, rules: o.rules, skill: o.skill ?? 'hard' });
    for (const id of o.people) this.join(id);
  }
  join(id: number) {
    const o = this.o,
      weather = typeof o.weather === 'function' ? o.weather(this.seats.length) : o.weather,
      up = new Pipe(weather, this.rand),
      down = new Pipe(weather, this.rand),
      shift = this.rand() * 1e5,
      drift = 1 + (this.rand() - 0.5) * 2e-4,
      clock = (t: number) => t * drift + shift,
      n = weather.kind === 'tcp' ? (weather.lanes ?? 1) : 1;
    const wire = (pipe: Pipe) => {
      const lanes = new Lanes();
      let at = 0;
      for (let k = 0; k < n; k++)
        lanes.add({ send: b => pipe.send(b, at, k), waiting: () => 0, open: () => true });
      return {
        lanes,
        send: (num: number, b: Uint8Array, now: number, late: number) => {
          at = this.t;
          return lanes.send(num, b, now, late);
        },
      };
    };
    const a = wire(down),
      z = wire(up);
    const link: Link = this.host.join(
      id,
      this.t,
      (num, b, now) => a.send(num, b, now, link.rtt * 1.25 + 25),
      l => a.lanes.got(num => this.host.arrived(l, num)),
    );
    const client: Client = new Client(JSON.parse(JSON.stringify(this.host.start(link))), (num, b, now) => {
      z.lanes.got(k => client.arrived(k));
      z.send(num, b, now, client.net.ping * 1.25 + 25);
    });
    const styles = dealStyles(this.host.world.players.length, 5);
    const seat: Seat = {
      client,
      link,
      up,
      down,
      id,
      clock,
      bot: new Bot(0, SKILLS[o.skill ?? 'hard'], id * 31 + 7, [], styles[id]),
      wrong: [],
      behind: [],
      jerks: [],
      unseen: 0,
      shownN: 0,
      missed: 0,
      events: {},
      drive: o.drive,
    };
    this.seats.push(seat);
    return seat;
  }
  run(seconds: number, each?: (s: number) => void) {
    for (let i = 0; i < seconds * 120; i++) {
      this.t += 1000 * DT;
      this.steps++;
      for (const s of this.seats) for (const b of s.up.take(this.t)) this.host.receive(s.link, b, this.t);
      const t0 = performance.now();
      if (!this.host.over) this.host.step(this.t);
      this.cpu += performance.now() - t0;
      for (const s of this.seats) this.play(s);
      each?.(i);
    }
    return this;
  }
  private play(s: Seat) {
    const now = s.clock(this.t),
      c = s.client;
    for (const b of s.down.take(this.t)) c.receive(b, now);
    const input = s.drive
      ? s.drive(c, this.steps)
      : c.world.players[0].alive
        ? s.bot.update(c.world, DT)
        : { ...emptyInput(), yaw: c.world.players[0].yaw };
    c.step(input, now);
    if (this.steps % 2) return;
    const w = c.world,
      was = w.players.map(p => ({ ...p.pos, life: p.life }));
    c.update(now, 1 / 60);
    for (const e of w.events) s.events[e.t] = (s.events[e.t] ?? 0) + 1;
    w.events = [];
    if (this.steps < 240) return;
    s.behind.push(((this.host.tick - c.view) * 1000) / 120);
    const frames = (this.host as unknown as { frames: Frame[] }).frames;
    for (let i = 1; i < w.players.length; i++) {
      const p = w.players[i],
        real = poseAt(frames, c.remote(i), c.view, w.arena.half)?.pose;
      if (!real?.alive || !p.alive || real.life !== p.life) continue;
      if (p.hidden) {
        s.unseen++;
        // Nothing may stand between the two and still be kept from you.
        const a = eyeOf(w.players[0]),
          b = v3(real.x, real.y + 1.5, real.z),
          l = dist(a, b);
        // Right after either has come back, word of it is still on the way.
        const settled = (this.settled[s.id * 32 + i] ??= { mine: 0, theirs: 0, at: 0 });
        if (settled.mine !== w.players[0].life || settled.theirs !== p.life)
          this.settled[s.id * 32 + i] = { mine: w.players[0].life, theirs: p.life, at: this.steps };
        else if (
          this.steps - settled.at > 60 &&
          w.players[0].alive &&
          // In the fog of war that only goes for whoever is near enough to make out.
          l < w.sight(w.players[0]) - 0.5 &&
          !raycast(w.arena.boxes, a, norm(sub(b, a)), l)
        )
          s.missed++;
        continue;
      }
      s.shownN++;
      s.wrong.push(Math.hypot(real.x - p.pos.x, real.y - p.pos.y, real.z - p.pos.z));
      if (was[i].life === p.life && !p.mantle)
        s.jerks.push(Math.hypot(p.pos.x - was[i].x - p.vel.x / 60, p.pos.z - was[i].z - p.vel.z / 60));
    }
  }
}

export const at = (list: number[], q: number) =>
  list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))] : 0;
export function report(lab: Lab) {
  const all = <T>(f: (s: Seat) => T[]) => lab.seats.flatMap(f),
    sum = (f: (s: Seat) => number) => lab.seats.reduce((n, s) => n + f(s), 0),
    secs = lab.t / 1000,
    hits = sum(s => s.client.tally.hits),
    fixes = all(s => s.client.net.fixes);
  return {
    hits,
    hidden: +((100 * sum(s => s.unseen)) / (sum(s => s.unseen + s.shownN) || 1)).toFixed(1),
    missed: sum(s => s.missed),
    agreed: +((100 * sum(s => s.client.tally.agreed)) / (hits || 1)).toFixed(2),
    ghosts: sum(s => s.client.tally.ghosts),
    behind: +at(
      all(s => s.behind),
      0.5,
    ).toFixed(0),
    wrong99: +at(
      all(s => s.wrong),
      0.99,
    ).toFixed(3),
    wrong999: +at(
      all(s => s.wrong),
      0.999,
    ).toFixed(3),
    jerk99: +at(
      all(s => s.jerks),
      0.99,
    ).toFixed(3),
    fix99: +at(fixes, 0.99).toFixed(4),
    fixMax: +Math.max(0, ...fixes.slice(-60000)).toFixed(3),
    downKBs: +(sum(s => s.down.bytes) / secs / lab.seats.length / 1000).toFixed(2),
    upKBs: +(sum(s => s.up.bytes) / secs / lab.seats.length / 1000).toFixed(2),
    cpuMs: +(lab.cpu / lab.steps).toFixed(3),
  };
}
