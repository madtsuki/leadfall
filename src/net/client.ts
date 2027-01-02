import { tileOf, turned } from '../sim/arena';
import { MAPS } from '../sim/maps';
import { DT, LEAD, WEAPONS } from '../sim/config';
import { copy, type V3, v3 } from '../sim/math';
import type { Stats } from '../sim/stats';
import { climbUp, type Ev, type Input, type Player, type Wall, World } from '../sim/world';
import type { Taped } from '../replay';
import { Reader, unwrap, Writer } from './bits';
import { type Command, round, roundView, writeUpload } from './commands';
import {
  type Frame,
  has,
  type Pose,
  poseAt,
  readInts,
  readPoses,
  readScore,
  scoreSize,
  readSelf,
  type Score,
  STEP,
  unpackSelf,
  whenOf,
} from './frame';
import { luckOf, type Start, wallIdOf } from './host';
import { codec, type Entry } from './journal';

/** Snapshots kept: the server never compares against one older than this. */
const KEEP = 140;
/** Input is sent again until the server has it, this many steps back at most. */
const REPEAT = 12;
/** Beyond this many metres a correction is a jump, not something to smooth over. */
const JUMP = 2;
/** The longest others are shown late, in ticks, however bad the connection. */
const LATEST = 45;

type Queued = { due: number; e: Entry };

/**
 * Your side of an online match. It moves you the moment you press a key, using the same rules as the server, then
 * checks that against what the server says. Everyone else is shown a moment in the past, where they really were.
 * The world it fills in always has you as player 0 on team 0, whoever you are on the server.
 */
export class Client {
  world: World;
  /** The moment others are shown at, in server ticks. */
  view = 0;
  /** What is still left of past corrections, to be added to where you are drawn. */
  off: V3 = v3();
  /** For the performance readout and for tests. */
  /** Everyone's numbers, when the server last sent them. */
  told: Stats[] | null = null;
  net = { ping: 0, late: 0, loss: 0, snaps: 0, bytes: 0, fixes: [] as number[] };
  tally = { hits: 0, agreed: 0, ghosts: 0, shots: 0 };

  private n: number;
  private each: number; // players in a team
  private seq: number;
  private pending: { c: Command; at: number }[] = [];
  private flushed: number;
  private frames: Frame[] = [];
  private selfs = new Map<number, Float32Array>();
  private newest = -1;
  private mask = 0;
  private done: number;
  private match: number;
  private luck: number;
  private me: number;
  private code;
  private w = new Writer();

  // events
  private nextEntry: number;
  private early = new Map<number, Entry>();
  private queue: Queued[] = [];
  private shotsShown = new Set<number>();
  private guesses = new Map<number, Set<number>>();
  private downed = new Map<number, number>();
  private climbs = new Map<number, { from: V3; dir: V3; speed: number }>();

  // walls: what the server confirmed, and those only predicted so far
  private solid = new Map<number, Wall>();
  private hoped = new Map<number, { wall: Wall; seq: number; until: number }>();
  private wallsMoved = false;
  private wentShown = new Set<number>(); // yours that made way for a newer one

  // clock
  private lateness: number[] = [];
  private base = Infinity;
  private bases: { at: number; v: number }[] = [];
  private started = false;
  private delay = 8;
  private latest: Score | null = null;
  private cast: { seq: number; view: number } = { seq: 0, view: 0 };
  private saidLive = false;

  constructor(
    readonly start: Start,
    /** Hands bytes to the connection. `id` goes up with each message. */
    private send: (id: number, b: Uint8Array, now: number) => void,
  ) {
    const arena = typeof start.arena === 'string' ? MAPS[start.arena] : start.arena;
    this.world = new World(1, { ...start.rules, arena });
    const w = this.world;
    w.events = [];
    w.pickups = [];
    this.n = w.players.length;
    this.each = this.n / w.teams;
    this.me = start.you;
    this.seq = this.flushed = this.done = start.seq;
    this.match = start.match;
    // Your team is shown as team 0, and so is its flag.
    w.flags = w.flags.map((_, t) => w.flags[this.team(t)]);
    this.luck = start.luck;
    this.nextEntry = start.journal;
    this.code = codec(arena.half);
    this.view = start.tick;
    w.online = {
      decides: false,
      luck: () => luckOf(this.luck, this.me, this.cast.seq),
      wallId: () => wallIdOf(this.me, this.cast.seq),
      seen: q => this.seen(q),
      cover: () => w.boxes,
    };
    for (const q of start.walls) {
      const wall = this.wall(q.id, q.owner, q, q.yaw, q.full);
      wall.hp = q.hp;
      wall.mined = q.mined;
      w.sink(wall);
      this.solid.set(q.id, wall);
    }
    w.walls = [...this.solid.values()];
    w.rebuild();
    if (start.tiles) w.setTiles(Uint8Array.from(start.tiles));
    w.slugs = start.slugs.map(s => ({ ...s, pos: { ...s.pos }, born: 0 }));
    w.pickups = start.drops.map(q => ({ ...q, pos: { ...q.pos }, vel: { ...q.vel }, born: 0 }));
  }

  // ---------------------------------------------------------------- who is who

  /** Server's player number to the one shown here, and back again: the swap undoes itself. */
  local(id: number) {
    const k = this.each,
      mine = Math.floor(this.me / k),
      at = this.me % k;
    let team = Math.floor(id / k),
      i = id % k;
    // Going back, your team arrives as team 0.
    const same = team === mine;
    if (same) i = i === at ? 0 : i === 0 ? at : i;
    team = same ? 0 : team === 0 ? mine : team;
    return team * k + i;
  }
  remote(id: number) {
    const k = this.each,
      mine = Math.floor(this.me / k),
      at = this.me % k;
    let team = Math.floor(id / k),
      i = id % k;
    if (team === 0) i = i === 0 ? at : i === at ? 0 : i;
    team = team === 0 ? mine : team === mine ? 0 : team;
    return team * k + i;
  }
  team(t: number) {
    const mine = Math.floor(this.me / this.each);
    return t === mine ? 0 : t === 0 ? mine : t;
  }
  stats(list: Stats[]) {
    return list.map((_, i) => list[this.remote(i)]);
  }

  // ---------------------------------------------------------------- your input

  /** One step of your input: acted on now, sent to the server at once or with the next one. */
  step(input: Input, now: number) {
    if (this.newest < 0) return;
    const w = this.world,
      p = w.players[0],
      c: Command = {
        seq: ++this.seq,
        life: p.life,
        view: roundView(this.view),
        input: round(input),
      },
      last = this.pending[this.pending.length - 1]?.c.input;
    this.pending.push({ c, at: now });
    if (this.pending.length > 240) this.pending.shift();
    const before = w.events.length;
    this.predict(c);
    for (const e of w.events.slice(before)) {
      if (e.t === 'shot' || e.t === 'swing') this.shotsShown.add(c.seq);
      if (e.t === 'hit' && e.from === 0)
        this.guesses.set(c.seq, (this.guesses.get(c.seq) ?? new Set()).add(e.to));
      if (e.t === 'wall') {
        const wall = w.walls.find(q => q.id === e.id)!;
        this.hoped.set(e.id, { wall, seq: c.seq, until: Infinity });
      }
      if (e.t === 'wallGone') this.wentShown.add(e.id);
    }
    for (const q of w.pickups) if (!q.rest) w.fall(q);
    const i = c.input,
      urgent =
        i.wall ||
        i.melt ||
        !!i.dump ||
        !!i.select ||
        !!i.emote ||
        !!i.alloy ||
        (i.fire && !last?.fire) ||
        (i.melee && !last?.melee) ||
        (i.jump && !last?.jump) ||
        !last;
    if (urgent || this.seq - this.flushed >= STEP) this.flush(now);
  }
  private predict(c: Command) {
    const w = this.world,
      p = w.players[0];
    this.cast = c;
    p.prev = copy(p.pos);
    w.act(p, c.input, DT, this.frozen(c.seq));
    for (let i = 1; i < this.n; i++) if (!w.players[i].hidden) w.part(p, w.players[i], DT, false);
  }
  /** The server tick at which a command will be played. */
  private tickOf(seq: number) {
    return this.newest * STEP + (seq - this.done);
  }
  private frozen(seq: number) {
    const s = this.latest;
    return s?.phase === 'countdown' && this.tickOf(seq) <= s.phaseEnds;
  }
  private flush(now: number) {
    const fresh = this.seq - this.flushed,
      many = Math.min(this.pending.length, 31, Math.max(fresh, REPEAT)),
      w = this.w.clear();
    writeUpload(w, {
      match: this.match,
      got: this.newest,
      mask: this.mask >>> 0,
      commands: this.pending.slice(this.pending.length - many).map(x => x.c),
    });
    this.flushed = this.seq;
    this.send(this.seq, w.done(), now);
  }
  /** Whether the server has used everything up to this message. */
  arrived(id: number) {
    return id <= this.done;
  }

  private seen(q: Player): Player | null {
    const got = poseAt(this.frames, this.remote(q.id), this.cast.view, this.world.arena.half)?.pose;
    if (!got?.alive || got.life !== q.life || has(got, 'hidden')) return null;
    return { ...q, pos: v3(got.x, got.y, got.z), height: got.height, hp: got.hp };
  }

  // ---------------------------------------------------------------- what the server says

  /** Takes in a snapshot. Anything damaged throws, and is ignored whole. */
  receive(bytes: Uint8Array, now: number) {
    const r = new Reader(bytes);
    if (r.u(4) !== this.match) return;
    const n = unwrap(r.u(16), Math.max(this.newest, Math.floor(this.start.tick / STEP)), 16),
      back = r.u(7),
      done = unwrap(r.u(16), this.done, 16);
    if (this.frames.some(f => f.n === n) || n <= this.newest - KEEP) return;
    const base = back ? this.frames.find(f => f.n === n - back) : null,
      self0 = back ? this.selfs.get(n - back) : null;
    if (back && (!base || !self0)) return;
    const w = this.world,
      self = readSelf(r, self0 ?? null),
      poses = readPoses(r, base ?? null, n, this.n, w.arena.half),
      score = readInts(r, base?.score ?? null, scoreSize(w)),
      frame: Frame = { n, poses, score },
      came: [number, Entry][] = [];
    for (let runs = r.v(2); runs > 0; runs--) {
      let at = unwrap(r.u(20), this.nextEntry, 20);
      for (let k = r.v(3); k > 0; k--) came.push([at++, this.code.read(r, n * STEP)]);
    }
    // Everything read cleanly: now it counts.
    this.heardAt = now;
    this.net.snaps++;
    this.net.bytes += bytes.length;
    this.clock(n, now);
    let i = this.frames.length;
    while (i > 0 && this.frames[i - 1].n > n) i--;
    this.frames.splice(i, 0, frame);
    this.selfs.set(n, self);
    while (this.frames.length && this.frames[0].n < Math.max(n, this.newest) - KEEP) {
      this.selfs.delete(this.frames[0].n);
      this.frames.shift();
    }
    const newer = n > this.newest;
    if (newer) {
      const d = this.newest < 0 ? 99 : n - this.newest;
      this.mask = d > 32 ? 0 : (d === 32 ? 0 : this.mask << d) | (1 << (d - 1));
      this.newest = n;
      this.done = done;
      this.latest = readScore(score, w.teams, this.n, w.flags.length, w.posts.length);
    } else {
      const d = this.newest - n;
      if (d <= 32) this.mask |= 1 << (d - 1);
    }
    for (const [at, e] of came) if (at >= this.nextEntry) this.early.set(at, e);
    for (let e; (e = this.early.get(this.nextEntry)); this.nextEntry++) {
      this.early.delete(this.nextEntry);
      this.happened(e);
    }
    if (newer) this.reconcile(self, now);
  }

  /** Starts again from what the server says and replays the input it hasn't used yet. */
  private reconcile(self: Float32Array, now: number) {
    const w = this.world,
      p = w.players[0],
      was = copy(p.pos),
      life = p.life,
      alive = p.alive;
    while (this.pending.length && this.pending[0].c.seq <= this.done) {
      const got = this.pending.shift()!;
      if (got.c.seq === this.done) this.net.ping += (now - got.at - this.net.ping) * 0.1;
    }
    for (const [id, h] of this.hoped) {
      if (h.seq <= this.done) h.until = Math.min(h.until, now + 400);
      if (now > h.until) {
        this.hoped.delete(id);
        this.wallsMoved = true;
      }
    }
    const redo = this.pending.some(x => x.c.input.wall);
    if (this.wallsMoved || redo) this.setWalls();
    unpackSelf(p, self);
    p.infiniteLead = false;
    // What you have bought goes with it, and both are as new as can be.
    const mine = this.latest!.players[this.me];
    w.ore[0] = mine.ore;
    w.builds[0] = mine.build;
    const said = w.events;
    w.events = [];
    for (const { c } of this.pending) this.predict(c);
    w.events = said;
    if (life === p.life && alive === p.alive) {
      const d = v3(was.x - p.pos.x, was.y - p.pos.y, was.z - p.pos.z),
        size = Math.hypot(d.x, d.y, d.z);
      this.net.fixes.push(size);
      if (this.net.fixes.length > 6000) this.net.fixes.shift();
      if (size > JUMP) this.off = v3();
      else if (size > 1e-4) this.off = v3(this.off.x + d.x, this.off.y + d.y, this.off.z + d.z);
    } else this.off = v3();
    for (const s of this.guesses.keys()) {
      if (s > this.done - 120) break;
      this.tally.ghosts += this.guesses.get(s)!.size;
      this.guesses.delete(s);
    }
    for (const s of this.shotsShown) {
      if (s > this.done - 600) break;
      this.shotsShown.delete(s);
    }
  }
  private setWalls() {
    const w = this.world,
      hoped = [...this.hoped.values()].filter(h => h.seq <= this.done && !this.solid.has(h.wall.id));
    w.walls = [...this.solid.values(), ...hoped.map(h => h.wall)];
    w.rebuild();
    this.wallsMoved = false;
  }
  private wall(id: number, owner: number, at: V3, yaw: number, full: number): Wall {
    const box = turned(at.x, at.y, at.z, 1.2, LEAD.wallHeight, 0.16, yaw);
    box.wallId = id;
    return { id, owner: this.local(owner), box, hp: full, full, yaw, born: this.world.time, mined: 0 };
  }

  // ---------------------------------------------------------------- things that happen once

  /** Changes to the world count at once. What others did is shown when their picture gets there. */
  private happened(e: Entry) {
    const w = this.world,
      say = (x: Ev) => w.events.push(x);
    let due = e.tick;
    switch (e.t) {
      case 'wall': {
        const known = this.hoped.get(e.id);
        this.hoped.delete(e.id);
        this.solid.set(e.id, known?.wall ?? this.wall(e.id, e.p, e.pos, e.yaw, e.full));
        this.wallsMoved = true;
        if (!known) say({ t: 'wall', p: this.local(e.p), id: e.id, pos: e.pos });
        return;
      }
      case 'wallGone':
        this.solid.delete(e.id);
        this.hoped.delete(e.id);
        this.wallsMoved = true;
        w.slugs = w.slugs.filter(s => s.wallId !== e.id);
        if (!this.wentShown.delete(e.id))
          say({ t: 'wallGone', id: e.id, pos: e.pos, yaw: e.yaw, mined: e.mined });
        return;
      case 'wallState': {
        const q = this.solid.get(e.id);
        if (!q) return;
        q.hp = e.hp;
        q.mined = e.mined;
        w.sink(q);
        return;
      }
      case 'drop':
        w.pickups.push({ ...e, born: w.time });
        return;
      case 'settle': {
        const q = w.pickups.find(x => x.id === e.id);
        if (q) Object.assign(q, { pos: e.pos, rest: true });
        return;
      }
      case 'dropsGone':
        w.pickups = w.pickups.filter(q => !e.ids.includes(q.id));
        return;
      case 'tile':
        if (e.hp && !w.tiles![e.id]) w.closeTile(e.id, e.hp);
        else if (e.hp) w.hurtTile(e.id, e.hp);
        else w.openTile(e.id);
        return;
      case 'clear':
        w.mendFloor();
        this.solid.clear();
        this.hoped.clear();
        this.wallsMoved = true;
        w.pickups = [];
        break;
      case 'volley':
      case 'swing':
        if (e.p === this.me) return this.show(e);
        due = this.dueOf(e.tick, e.p);
        break;
      case 'hit':
        if (e.from === this.me || e.to === this.me) return this.show(e);
        due = this.dueOf(e.tick, e.to);
        break;
      case 'death':
        if (e.p === this.me || e.by === this.me) return this.show(e);
        due = this.dueOf(e.tick, e.p);
        break;
      case 'phase':
      case 'zone':
      case 'post':
      case 'flag':
      case 'slugsGone':
      case 'crumble':
        due = Math.ceil(e.tick / STEP) * STEP;
        break;
      default:
        if (e.p === this.me) {
          // Your own moves were shown when you made them.
          if (e.t === 'spawn' || e.t === 'dig' || e.t === 'pickup' || e.t === 'alloy') this.show(e);
          return;
        }
        due = this.dueOf(e.tick, e.p);
    }
    this.queue.push({ due, e });
  }
  private dueOf(tick: number, id: number) {
    const n = Math.ceil(tick / STEP),
      f = this.frames.find(q => q.n === n);
    return f ? whenOf(f, id) : n * STEP;
  }
  private show(e: Entry) {
    const w = this.world,
      say = (x: Ev) => w.events.push(x);
    switch (e.t) {
      case 'volley': {
        const p = this.local(e.p),
          mine = e.p === this.me,
          seq = mine ? unwrap(e.seq, this.done, 16) : 0,
          quiet = mine && this.shotsShown.has(seq),
          g = WEAPONS[e.weapon],
          value = (g.perShot * LEAD.missReturn) / g.pellets;
        if (mine) this.tally.shots++;
        for (const { pos, on } of e.ends) {
          if (!on) continue;
          const tile = tileOf(on.wallId),
            held = tile >= 0 ? !!w.tiles?.[tile] : on.wallId < 0 || this.solid.has(on.wallId);
          if (on.slug && held)
            w.slugs.push({
              id: on.slug,
              pos,
              normal: on.normal,
              value,
              born: w.time,
              wallId: on.wallId < 0 ? undefined : on.wallId,
            });
          if (!quiet) say({ t: 'impact', pos, normal: on.normal, lead: value > 0, metal: on.metal });
        }
        while (w.slugs.length > LEAD.maxSlugs) w.slugs.shift();
        if (quiet) return;
        if (p) w.players[p].sinceShot = 0;
        say({ t: 'shot', p, weapon: e.weapon, ends: e.ends.map(x => x.pos) });
        return;
      }
      case 'swing': {
        if (e.p === this.me && this.shotsShown.has(unwrap(e.seq, this.done, 16))) return;
        if (e.on) say({ t: 'impact', pos: e.on.pos, normal: e.on.normal, lead: false, metal: e.on.metal });
        say({ t: 'swing', p: this.local(e.p), hit: e.hit, end: e.on?.pos ?? null });
        return;
      }
      case 'hit': {
        const from = this.local(e.from),
          to = this.local(e.to);
        if (from === 0) {
          const seq = unwrap(e.seq, this.done, 16),
            guess = this.guesses.get(seq);
          this.tally.hits++;
          if (guess?.delete(to)) {
            this.tally.agreed++;
            if (!guess.size) this.guesses.delete(seq);
            return;
          }
        }
        say({ t: 'hit', from, to, dmg: e.dmg, head: e.head, pos: e.pos, dir: e.dir, clang: e.clang });
        return;
      }
      case 'death': {
        const p = this.local(e.p);
        this.downed.set(p, w.players[p].life);
        if (p) w.players[p].alive = false;
        const { pos, dir, force, run, weapon, head, badges, fall } = e;
        say({ t: 'death', p, by: this.local(e.by), pos, dir, force, run, weapon, head, badges, fall });
        return;
      }
      case 'slugsGone': {
        const gone = new Set(e.ids);
        w.slugs = w.slugs.filter(s => !gone.has(s.id));
        return;
      }
      case 'clear':
        w.slugs = [];
        return;
      case 'zone':
        say({ t: 'zone', did: e.did, team: e.team < 0 ? -1 : this.team(e.team) });
        return;
      case 'post':
        say({
          t: 'post',
          i: e.i,
          team: this.team(e.team),
          from: e.from < 0 ? -1 : this.team(e.from),
          by: this.local(e.by),
        });
        return;
      case 'flag':
        say({ t: 'flag', did: e.did, team: this.team(e.team), by: e.by < 0 ? -1 : this.local(e.by) });
        return;
      case 'phase':
        if (e.phase === 'live') this.goLive();
        else {
          if (e.phase === 'countdown') this.saidLive = false;
          say({ t: 'phase', phase: e.phase, winner: e.winner < 0 ? -1 : this.team(e.winner) });
        }
        return;
      case 'wall':
      case 'wallGone':
      case 'wallState':
      case 'drop':
      case 'settle':
      case 'dropsGone':
      case 'tile':
        return;
      case 'crumble':
        w.crumbling = true;
        say({ t: 'crumble' });
        return;
      default: {
        const p = this.local(e.p);
        say({ ...e, p } as unknown as Ev);
      }
    }
  }
  /** Said when your own input is let go, not when word of it gets here. */
  private goLive() {
    if (this.saidLive) return;
    this.saidLive = true;
    this.world.events.push({ t: 'phase', phase: 'live', winner: -1 });
  }

  // ---------------------------------------------------------------- others, a moment ago

  /** Notes how late a snapshot came, compared with the quickest ones. */
  private clock(n: number, now: number) {
    const v = now * 0.12 - n * STEP;
    this.bases = this.bases.filter(b => now - b.at < 5000 && b.v < v);
    this.bases.push({ at: now, v });
    this.base = this.bases[0].v;
    if (n > this.newest) {
      // One that is lost, or overtaken, was as late as whatever came in its place.
      const lost = this.newest < 0 ? 0 : Math.min(30, n - this.newest - 1);
      for (let k = lost; k >= 0; k--) this.lateness.push(v - this.base + k * STEP);
      this.net.loss += ((lost ? 1 : 0) - this.net.loss) * 0.02;
      while (this.lateness.length > 300) this.lateness.shift();
      if (n % 6 === 0 || this.lateness.length < 20) {
        const sorted = [...this.lateness].sort((a, b) => a - b),
          q = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.97))];
        this.net.late = q / 0.12;
        this.delay = Math.min(LATEST, STEP + q + 0.6);
      }
    }
  }

  /** Once a frame: moves everyone else on. `dt` is real seconds since the last time. */
  update(now: number, dt: number) {
    if (this.newest < 0) return;
    const w = this.world,
      want = now * 0.12 - this.base - this.delay;
    if (!this.started || Math.abs(want - this.view) > 60) {
      this.view = want;
      this.started = true;
    } else {
      // Catching up is spread out, so nobody visibly speeds up.
      const gap = want - (this.view + dt * 120);
      this.view += Math.max(0, dt * 120 * (1 + Math.min(0.08, Math.max(-0.08, gap * 0.02))));
    }
    const fade = Math.exp(-dt / 0.07);
    this.off = v3(this.off.x * fade, this.off.y * fade, this.off.z * fade);
    w.time = this.view * DT;
    this.applyScore(dt);
    for (let i = 1; i < this.n; i++) this.pose(w.players[i], dt);
    for (const f of w.flags) if (f.by >= 0) f.pos = copy(w.players[f.by].pos);
    if (this.wallsMoved) this.setWallsNow();
    this.queue.sort((a, b) => a.due - b.due);
    while (this.queue.length && this.queue[0].due <= this.view) this.show(this.queue.shift()!.e);
  }
  /** Confirmed walls plus every predicted one still in play. */
  private setWallsNow() {
    const w = this.world,
      extra = [...this.hoped.values()].map(h => h.wall).filter(q => !this.solid.has(q.id));
    w.walls = [...this.solid.values(), ...extra];
    w.rebuild();
    this.wallsMoved = false;
  }

  private applyScore(dt: number) {
    let f = this.frames[0];
    for (const q of this.frames) if (q.n * STEP <= this.view) f = q;
    const w = this.world,
      s = readScore(f.score, w.teams, this.n, w.flags.length, w.posts.length),
      at = this.view,
      mine = this.tickOf(this.seq);
    w.phase = s.phase;
    w.round = s.round;
    w.phaseT = s.phase === 'countdown' ? (s.phaseEnds - mine) * DT : (s.phaseEnds - at) * DT;
    if (s.phase === 'countdown' && w.phaseT <= 0) {
      w.phase = 'live';
      this.goLive();
    }
    w.timeLeft =
      s.phase === 'live'
        ? Math.max(0, (s.timeEnds - at) * DT)
        : s.phase === 'countdown'
          ? s.timeEnds * DT
          : 0;
    w.lastWinner = s.lastWinner < 0 ? -1 : this.team(s.lastWinner);
    if (w.zone) {
      const z = s.zone;
      Object.assign(w.zone, {
        i: z.i,
        open: z.open,
        contested: z.contested,
        team: z.team < 0 ? -1 : this.team(z.team),
        t: Math.max(0, s.phase === 'countdown' ? z.ends * DT : (z.ends - at) * DT),
      });
    }
    for (let t = 0; t < w.teams; t++) {
      w.wins[this.team(t)] = s.wins[t];
      w.points[this.team(t)] = s.points[t];
    }
    w.turn(dt);
    s.players.forEach((q, id) => {
      const i = this.local(id);
      w.kills[i] = q.kills;
      w.deaths[i] = q.deaths;
      w.livesLeft[i] = q.lives;
      w.back[i] = Math.max(0, (q.back - at) * DT);
      if (!i) return;
      w.ore[i] = q.ore;
      w.builds[i] = q.build;
    });
    s.posts.forEach((q, i) =>
      Object.assign(w.posts[i], {
        ...q,
        team: q.team < 0 ? -1 : this.team(q.team),
        by: q.by < 0 ? -1 : this.team(q.by),
      }),
    );
    s.flags.forEach((q, team) => {
      const f = w.flags[this.team(team)];
      f.by = q.by < 0 ? -1 : this.local(q.by);
      f.away = q.away;
      f.t = Math.max(0, (q.ends - at) * DT);
      if (f.by < 0) f.pos = q.away ? v3(q.x, q.y, q.z) : copy(f.home);
    });
  }

  private pose(p: Player, dt: number) {
    const got = poseAt(this.frames, this.remote(p.id), this.view, this.world.arena.half);
    if (!got) return;
    this.fill(p, got.pose, dt);
    if (this.downed.get(p.id) === p.life) p.alive = false;
  }
  private fill(p: Player, q: Pose, dt: number) {
    p.life = q.life;
    p.alive = q.alive;
    p.hidden = has(q, 'hidden');
    // They stay where they were last seen, unseen.
    if (p.hidden) {
      p.vel = v3();
      p.forge = p.mantle = null;
      p.smelt = 0;
      this.climbs.delete(p.id);
      p.healing = p.emote = 0;
      p.sliding = p.digging = p.sprinting = false;
      return;
    }
    const came = p.vel;
    p.pos = v3(q.x, q.y, q.z);
    p.prev = p.pos;
    p.vel = v3(q.vx, q.vy, q.vz);
    p.yaw = q.yaw;
    p.pitch = q.pitch;
    p.height = q.height;
    p.hp = q.hp;
    p.heat = q.heat;
    p.weapon = q.weapon;
    p.emote = q.emote;
    p.veil = q.veil;
    p.shield = q.shield;
    p.helm = q.helm;
    p.smeltT = q.smelt && p.smelt ? p.smeltT + dt : 0;
    p.smelt = +q.smelt;
    p.rush = +q.rush;
    p.stoke = +q.stoke;
    for (const k of ['grounded', 'sprinting', 'crouching', 'ads', 'sliding', 'digging'] as const)
      p[k] = has(q, k);
    p.safe = has(q, 'safe') ? 1 : 0;
    p.healing = has(q, 'healing') ? p.healing + dt : 0;
    p.airTime = p.grounded ? 0 : p.airTime + dt;
    p.slideTime = p.sliding ? p.slideTime + dt : 0;
    p.sinceShot += dt;
    p.forge = q.forge ? { weapon: q.forge, t: p.forge?.weapon === q.forge ? p.forge.t + dt : 0 } : null;
    if (has(q, 'mantle')) {
      let climb = this.climbs.get(p.id);
      if (!climb) {
        const speed = Math.hypot(came.x, came.z),
          left = 1 - climbUp(q.climb),
          from = copy(p.pos);
        // First seen part of the way up: work back to where it began.
        if (left > 0.1) from.y = q.ledge - (q.ledge - q.y) / left;
        const dir =
          speed > 2 ? v3(came.x / speed, 0, came.z / speed) : v3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
        this.climbs.set(p.id, (climb = { from, dir, speed }));
      }
      const { from, dir, speed } = climb;
      p.mantle = {
        t: q.climb,
        dur: 0.4,
        from,
        to: v3(from.x + dir.x * 0.6, q.ledge, from.z + dir.z * 0.6),
        dir,
        speed,
      };
    } else if (p.mantle) {
      p.mantle = null;
      this.climbs.delete(p.id);
    }
  }
  private double: Player | null = null;
  /** Everyone as the server had them at the moment shown, you included, for the replay of how you died. */
  record(dt: number): Taped {
    const w = this.world,
      got = poseAt(this.frames, this.me, this.view, w.arena.half);
    this.double ??= { ...w.players[0], forge: null, mantle: null };
    if (got) this.fill(this.double, got.pose, dt);
    return {
      time: w.time,
      players: [this.double, ...w.players.slice(1)],
      walls: w.walls,
      tiles: w.tiles,
      flags: w.flags,
      builds: w.builds,
      hour: w.hour,
      slugs: w.slugs,
      pickups: w.pickups,
      posts: w.posts,
      zone: w.zone,
    };
  }
  private heardAt = 0;
  /** Milliseconds since the server was last heard from. */
  /** How long ago others are shown, in ms, the trip here included. */
  get behind() {
    return this.net.ping / 2 + this.delay / 0.12;
  }
  quiet(now: number) {
    return now - this.heardAt;
  }
}
