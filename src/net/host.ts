import { Bot, dealStyles, SKILLS } from '../ai/bot';
import { swapHabit } from '../ai/habits';
import { swapStudies } from '../ai/intel';
import { type Arena, type Box, liveBoxes, raycast } from '../sim/arena';
import { type MapId, nameOf } from '../sim/maps';
import { DT } from '../sim/config';
import { ALLOY } from '../sim/alloys';
import { dist, rng, type V3, v3 } from '../sim/math';
import { PLAY } from '../sim/plays';
import { Pace, type Recap } from '../sim/recap';
import { newStats, type Stats } from '../sim/stats';
import { emptyInput, type Ev, type Input, type Player, World, type WorldOptions } from '../sim/world';
import { Reader, Writer } from './bits';
import { type Command, readUpload } from './commands';
import {
  type Frame,
  packScore,
  packSelf,
  POSE,
  poseAt,
  maskPose,
  STEP,
  writeInts,
  writeOne,
  writePose,
  writeSelf,
} from './frame';
import { codec, type Entry, SMALL } from './journal';
import { type About, type Clip, Reel } from './reel';

/** Snapshots kept to compare against and to look back in: about two seconds. */
const KEEP = 128;
/** Steps a player may fall behind and still make up: a stall this long loses none of their input. */
const CREDIT = 30;
/** Steps a shot can look back. Beyond this ping you have to lead your target a little. */
const LOOK_BACK = 36;
/** The most any one player is shown late so that their uneven connection looks smooth to others. */
const SMOOTH = 12;
/**
 * Players are only told where someone is if they could see them, hear them, or soon might. Otherwise an altered game
 * could show everyone through walls. Running can be heard for `loud` metres, and nobody is hidden within `near`. A few metres are allowed to either
 * side of both bodies, more on a slower connection, so nobody appears late round a corner. Whoever has a flag is shown to
 * everyone, so they are never hidden.
 */
const SIGHT = { near: 12, loud: 26, hold: 48, every: 6 };
/** Bytes of events in one message, so it still fits in a single packet. */
const ROOM = 900;

/** Wall numbers both machines can work out for themselves. */
export const wallIdOf = (id: number, seq: number) => id * 2 ** 26 + (seq % 2 ** 26) + 1;
export const luckOf = (seed: number, id: number, seq: number) =>
  rng((Math.imul(seed ^ (id * 0x9e3779b1), 0x85ebca6b) ^ Math.imul(seq, 0xc2b2ae35)) >>> 0);

/** All a player's machine needs to show the match from wherever it has got to. */
export interface Start {
  match: number;
  luck: number;
  you: number;
  seq: number;
  tick: number;
  rules: WorldOptions;
  arena: Arena | MapId; // hand-made ones go by name
  walls: {
    id: number;
    owner: number;
    x: number;
    y: number;
    z: number;
    yaw: number;
    hp: number;
    full: number;
    mined: number;
  }[];
  slugs: {
    id: number;
    pos: World['slugs'][0]['pos'];
    normal: World['slugs'][0]['normal'];
    value: number;
    wallId?: number;
  }[];
  drops: World['pickups'];
  /** Strength left in each piece of a floor that breaks. */
  tiles?: number[];
  journal: number;
}

/** One player's connection, as the match sees it. */
export class Link {
  /** Input waiting to be used, oldest first. */
  queue: Command[] = [];
  heard: number; // newest input number received
  done: number; // newest one used
  credit = 0;
  slack = 0;
  last: Input = emptyInput();
  known = 0; // server tick of the newest snapshot they had when they sent what is being played
  // How snapshots are getting through.
  got = -1;
  sent = new Map<number, { at: number; entries: number[] }>();
  rtt = 60;
  ackAt = 0;
  // Events: what they have, what must go again, and where new ones start.
  has = new Set<number>();
  floor: number;
  next: number;
  again: number;
  lost: number[] = [];
  bytes = 0;
  packets = 0;
  /** Until which tick each player stays in view, and who was in view in each snapshot sent, as bits. */
  views: number[] = [];
  masks = new Uint32Array(KEEP);
  private credits: number[] = [];
  private queued: number[] = [];

  constructor(
    readonly id: number,
    seq: number,
    journal: number,
    readonly from: number,
    /** Hands a snapshot to the connection. False means nothing could be sent. */
    readonly send: (n: number, b: Uint8Array, now: number) => boolean,
    readonly onGot: (l: Link) => void = () => {},
  ) {
    this.heard = this.done = seq;
    this.floor = this.next = this.again = journal;
  }
  /** Once per snapshot: how uneven the input has been, and what to allow for it. */
  settle(n: number) {
    this.credits.push(this.credit);
    this.queued.push(this.queue.length);
    if (this.credits.length > 90) this.credits.shift();
    if (this.queued.length > 60) this.queued.shift();
    const want = Math.min(SMOOTH, Math.max(...this.credits));
    if (this.slack < want && n % 2 === 0) this.slack++;
    else if (this.slack > want && n % 30 === 0) this.slack--;
    if (n % 60) return;
    // Two machines' clocks never quite agree. Let a step go, or allow one more, about once a second at most.
    if (this.credits.length >= 60 && Math.min(...this.credits.slice(-60)) > 1) this.credit--;
    if (this.queued.length >= 60 && Math.min(...this.queued) > 0) this.credit++;
  }
}

interface Seat {
  link: Link | null;
  bot: Bot | null;
}

export interface HostOptions {
  match: number;
  seed: number;
  rules: WorldOptions;
  skill: keyof typeof SKILLS;
  /** Somebody was brought down by somebody else, at this time by the match's clock. */
  onKill?: (p: number, by: number, at: number) => void;
  onEnd?: (winner: number, stats: Stats[], recap: Recap[]) => void;
  /**
   * The best moment of all, and who else had one, the best first. Said once, a moment after the end so that the last
   * shot is in it.
   */
  onPlays?: (best: Clip | null, all: About[]) => void;
}

/** Runs one match and decides everything in it. Knows nothing about sockets, so tests can run it at any speed. */
export class Host {
  world: World;
  tick = 0;
  seats: Seat[];
  over = false;
  /** The last shot has rung out too, and there is nothing left to play. */
  done = false;
  private overAt = 0;
  private reel: Reel;
  private pace: Pace;
  /** Shots fired by people, and how far back they had to look, for measuring. */
  lookedBack = 0;
  private luck: number;
  private bots: (Bot | null)[] = [];
  private styles;
  private frames: Frame[] = [];
  private selfs: Float32Array[][] = [];
  private journal: { bits: Writer; tick: number }[] = [];
  /** Until which tick each player can be heard wherever they are: shooting and talking carry. */
  private loudUntil: number[] = [];
  private masked: Int32Array[] = [];
  private none: Int32Array | null = null;
  private first = 0; // number of the oldest entry kept
  private code;
  private slugs = new Set<number>();
  private newest = 0;
  private drops = new Map<number, boolean>();
  private walls = new Map<number, string>();
  private tiles: Uint8Array | null = null; // as last announced
  private w = new Writer();
  // Whose input is being played, for the hooks below.
  private actor: { p: Player; seq: number; view: number; known: number; human: boolean } | null = null;

  constructor(private o: HostOptions) {
    this.world = new World(o.seed, o.rules);
    this.reel = new Reel(this.world);
    this.pace = new Pace(this.world);
    this.luck = (o.seed * 7919 + 13) >>> 0;
    const n = this.world.players.length;
    this.styles = dealStyles(n, o.seed);
    this.seats = Array.from({ length: n }, () => ({ link: null, bot: null }));
    this.code = codec(this.world.arena.half);
    this.tiles = this.world.tiles;
    for (let i = 0; i < n; i++) this.toBot(i);
    this.world.online = {
      decides: true,
      luck: () => luckOf(this.luck, this.actor!.p.id, this.actor!.seq),
      wallId: () => wallIdOf(this.actor!.p.id, this.actor!.seq),
      seen: q => this.seen(q),
      cover: () => this.cover(),
    };
  }

  // ---------------------------------------------------------------- who is playing

  private toBot(i: number) {
    const bot = new Bot(i, SKILLS[this.o.skill], this.o.seed + i + 1 + this.tick, this.bots, this.styles[i]);
    this.bots[i] = bot;
    this.seats[i] = { link: null, bot };
  }
  /** What the bots had learned of whoever left a seat, until they are back or somebody else has it. */
  private learned: { studies: ReturnType<typeof swapStudies>; habit: ReturnType<typeof swapHabit> }[] = [];
  /** Puts a person in a seat a bot was keeping warm. */
  join(i: number, now: number, send: Link['send'], onGot?: Link['onGot'], back = false) {
    this.bots[i] = null;
    const link = new Link(i, this.tick, this.first + this.journal.length, this.tick, send, onGot);
    link.ackAt = now;
    // What the bot did isn't theirs.
    if (!back) {
      this.world.stats[i] = newStats();
      this.world.afresh(i);
      this.reel.forget(i);
      this.pace.forget(i);
    }
    const was = back ? this.learned[i] : undefined;
    swapStudies(this.world, i, was?.studies);
    swapHabit(this.world, i, was?.habit);
    delete this.learned[i];
    link.last.yaw = this.world.players[i].yaw;
    this.seats[i] = { link, bot: null };
    return link;
  }
  leave(i: number) {
    if (!this.seats[i].link) return;
    this.toBot(i);
    this.learned[i] = { studies: swapStudies(this.world, i), habit: swapHabit(this.world, i) };
  }
  start(link: Link): Start {
    const w = this.world,
      arena = w.arena;
    return {
      match: this.o.match,
      luck: this.luck,
      you: link.id,
      seq: link.heard,
      tick: this.tick,
      rules: { ...this.o.rules, arena: undefined },
      arena: nameOf(arena) ?? arena,
      walls: w.walls.map(q => ({
        id: q.id,
        owner: q.owner,
        x: q.box.turn!.x,
        y: q.box.min.y,
        z: q.box.turn!.z,
        yaw: q.yaw,
        hp: q.hp,
        full: q.full,
        mined: q.mined,
      })),
      // Only what has been announced: the rest follows as events.
      slugs: w.slugs
        .filter(s => this.slugs.has(s.id))
        .map(s => ({ id: s.id, pos: s.pos, normal: s.normal, value: s.value, wallId: s.wallId })),
      drops: w.pickups.filter(q => this.drops.has(q.id)),
      tiles: this.tiles ? [...this.tiles] : undefined,
      journal: link.next,
    };
  }

  // ---------------------------------------------------------------- shots, as the shooter saw things

  private seen(q: Player): Player | null {
    const a = this.actor!;
    if (!a.human) return q;
    const got = poseAt(this.frames, q.id, a.view, this.world.arena.half)?.pose;
    if (!got || !got.alive || got.life !== (q.life & 255)) return null;
    return Object.assign(Object.create(q) as Player, {
      pos: { x: got.x, y: got.y, z: got.z },
      height: got.height,
      hp: got.hp,
    });
  }
  private cover(): Box[] {
    const a = this.actor!,
      w = this.world;
    // A wall they hadn't been told about yet doesn't stop the shot. Their own always does.
    const unseen = a.human && w.walls.some(q => q.owner !== a.p.id && q.born > a.known * DT + 1e-6);
    return unseen
      ? liveBoxes(
          w.ground,
          w.walls.filter(q => q.owner === a.p.id || q.born <= a.known * DT + 1e-6).map(q => q.box),
        )
      : w.boxes;
  }

  // ---------------------------------------------------------------- input

  receive(link: Link, bytes: Uint8Array, now: number) {
    if (this.seats[link.id].link !== link) return;
    const newest = this.frames.length ? this.frames[this.frames.length - 1].n : 0,
      u = readUpload(new Reader(bytes), link.heard, newest);
    if (u.match !== this.o.match) return;
    if (u.got >= 0 && u.got <= newest) this.acknowledge(link, u.got, u.mask, now);
    for (const c of u.commands) {
      if (c.seq <= link.heard) continue;
      // Input that never arrived: keep doing what they were doing, without repeating any one-off action.
      for (let gap = Math.min(CREDIT, c.seq - link.heard - 1); gap > 0; gap--)
        link.queue.push({
          ...c,
          seq: c.seq - gap,
          input: {
            ...c.input,
            select: null,
            wall: false,
            melt: false,
            dump: 0,
            emote: 0,
            alloy: 0,
            fire: link.last.fire && c.input.fire,
            melee: link.last.melee && c.input.melee,
          },
        });
      link.heard = c.seq;
      link.queue.push(Object.assign(c, { known: Math.max(0, u.got) * STEP }));
    }
  }

  private play(link: Link, p: Player, c: Command) {
    link.done = c.seq;
    const input = c.life === (p.life & 15) ? c.input : { ...emptyInput(), yaw: p.yaw, pitch: p.pitch };
    link.last = c.input;
    // Nobody is this far behind. Claiming to be must not make walls they were told of long ago go away.
    const known = Math.max((c as Command & { known?: number }).known ?? link.known, this.tick - LOOK_BACK);
    link.known = known;
    if (input.fire || input.melee) this.lookedBack = this.tick - c.view;
    this.act(p, input, {
      p,
      seq: c.seq,
      view: Math.min(this.tick + STEP, Math.max(this.tick - LOOK_BACK, c.view)),
      known,
      human: true,
    });
  }
  private act(p: Player, input: Input, actor: NonNullable<Host['actor']>) {
    this.actor = actor;
    const from = this.world.events.length;
    this.world.act(p, input);
    if (this.world.events.length > from) this.note(this.world.events.splice(from), actor.seq);
  }

  // ---------------------------------------------------------------- time

  /** One step of the match. */
  step(now: number) {
    this.tick++;
    const w = this.world;
    w.open();
    this.flush();
    for (const p of w.players) p.prev = { x: p.pos.x, y: p.pos.y, z: p.pos.z };
    for (let i = 0; i < this.seats.length; i++) {
      const { link, bot } = this.seats[i],
        p = w.players[i];
      if (bot) {
        const input = bot.update(w, DT);
        this.act(p, input, { p, seq: this.tick, view: this.tick, known: this.tick, human: false });
        continue;
      }
      if (!link) continue;
      link.credit++;
      while (link.queue.length && link.credit > 0) {
        this.play(link, p, link.queue.shift()!);
        link.credit--;
      }
      // Nothing heard for too long: the body still falls and stops, and that time is gone.
      if (link.credit > CREDIT) {
        const l = link.last;
        this.act(
          p,
          { ...emptyInput(), yaw: l.yaw, pitch: l.pitch, crouch: l.crouch },
          { p, seq: link.done, view: this.tick, known: link.known, human: true },
        );
        link.credit--;
      }
      // More than can be made up: skip to the present, keeping any one-off action from what is skipped.
      if (link.queue.length > 6) {
        const skipped = link.queue.splice(0, link.queue.length - 2),
          to = link.queue[0].input;
        for (const c of skipped) {
          to.select ??= c.input.select;
          to.melt ||= c.input.melt;
          to.dump ||= c.input.dump;
          to.emote ||= c.input.emote;
          to.alloy ||= c.input.alloy;
          to.jump ||= c.input.jump;
          if (c.input.wall && !to.wall)
            Object.assign(to, {
              wall: true,
              wallAimed: c.input.wallAimed,
              wallTurn: c.input.wallTurn,
              aim: to.fire ? to.aim : c.input.aim,
            });
        }
        link.done = skipped[skipped.length - 1].seq;
      }
    }
    w.close();
    this.flush();
    if (this.tick % STEP === 0) this.snapshot(now);
    this.reel.step(this.tick);
    if (!this.over) this.pace.step();
    if (!this.over || this.done || this.tick - this.overAt < PLAY.after / DT) return;
    this.done = true;
    const all = this.reel.finish();
    this.o.onPlays?.(all.length ? this.reel.clip(all[0].by) : null, all);
  }
  /** Somebody's best moment, once the match is over. */
  moment(seat: number) {
    return this.done ? this.reel.clip(seat) : null;
  }
  private flush() {
    const w = this.world;
    if (!w.events.length) return;
    const list = w.events;
    w.events = [];
    this.note(list, 0);
  }

  // ---------------------------------------------------------------- what happened, once each

  private add(e: Omit<Entry, 'tick'>) {
    const bits = new Writer();
    this.code.write(bits, { ...e, tick: this.tick } as Entry);
    this.journal.push({ bits, tick: this.tick });
    if (this.journal.length > 6000) this.first += this.journal.splice(0, 2000).length;
  }
  private note(events: Ev[], seq: number) {
    const w = this.world;
    this.reel.saw(events);
    let marks: Extract<Ev, { t: 'impact' }>[] = [];
    for (const e of events) {
      switch (e.t) {
        case 'impact':
          marks.push(e);
          break;
        case 'shot': {
          this.loud(e.p, 60);
          // One entry for the shot, what each pellet struck and the lead it left there.
          const lodged = new Map<object, World['slugs'][0]>();
          for (let i = w.slugs.length - 1; i >= 0 && w.slugs[i].id > this.newest; i--)
            lodged.set(w.slugs[i].pos, w.slugs[i]);
          this.add({
            t: 'volley',
            p: e.p,
            weapon: e.weapon,
            seq,
            ends: e.ends.map(pos => {
              const m = marks.find(q => q.pos === pos),
                s = lodged.get(pos);
              if (s) {
                this.slugs.add(s.id);
                this.newest = Math.max(this.newest, s.id);
              }
              return {
                pos,
                on: m
                  ? { normal: m.normal, metal: m.metal, slug: s?.id ?? 0, wallId: s?.wallId ?? -1 }
                  : null,
              };
            }),
          } as Omit<Entry, 'tick'>);
          marks = [];
          break;
        }
        case 'swing': {
          const m = marks.find(q => q.pos === e.end);
          marks = [];
          this.add({
            t: 'swing',
            p: e.p,
            seq,
            hit: e.hit,
            on: m ? { pos: m.pos, normal: m.normal, metal: m.metal } : null,
          } as Omit<Entry, 'tick'>);
          break;
        }
        case 'hit':
          this.add({ ...e, seq } as Omit<Entry, 'tick'>);
          break;
        case 'wall': {
          const q = w.walls.find(x => x.id === e.id);
          if (!q) break;
          this.walls.set(q.id, `${Math.ceil(q.hp)} 0`);
          this.add({
            t: 'wall',
            p: e.p,
            id: e.id,
            yaw: q.yaw,
            full: q.full,
            pos: { x: q.box.turn!.x, y: q.box.min.y, z: q.box.turn!.z },
          } as Omit<Entry, 'tick'>);
          break;
        }
        case 'wallGone':
          this.walls.delete(e.id);
          this.add(e as Omit<Entry, 'tick'>);
          break;
        case 'death':
          if (e.by >= 0 && e.by !== e.p) this.o.onKill?.(e.p, e.by, w.time);
          this.add(e as Omit<Entry, 'tick'>);
          break;
        case 'phase':
          if (e.phase === 'countdown') {
            this.slugs.clear();
            this.drops.clear();
            this.walls.clear();
            this.tiles = w.tiles;
            this.add({ t: 'clear' });
          }
          this.add(e as Omit<Entry, 'tick'>);
          if (e.phase === 'matchOver') {
            this.over = true;
            this.overAt = this.tick;
            this.o.onEnd?.(e.winner, w.stats, this.pace.finish(this.seats.map(s => !!s.link)));
          }
          break;
        // Only the player themselves would notice, and their own machine has already shown it.
        case 'dry':
        case 'denied':
        case 'refused':
        case 'forgeCancel':
          break;
        default:
          if ((SMALL as readonly string[]).includes(e.t) || e.t in PLAIN) this.add(e as Omit<Entry, 'tick'>);
      }
    }
  }
  /** Lead and walls that changed since the last snapshot. */
  private objects() {
    const w = this.world;
    if (this.slugs.size) {
      const now = new Set<number>();
      for (const s of w.slugs) now.add(s.id);
      const gone = [...this.slugs].filter(id => !now.has(id));
      for (const id of gone) this.slugs.delete(id);
      for (let i = 0; i < gone.length; i += 200)
        this.add({ t: 'slugsGone', ids: gone.slice(i, i + 200) } as Omit<Entry, 'tick'>);
    }
    const now = new Set<number>();
    for (const q of w.pickups) {
      now.add(q.id);
      const rest = this.drops.get(q.id);
      if (rest === undefined) this.add({ t: 'drop', ...q } as Omit<Entry, 'tick'>);
      else if (q.rest && !rest) this.add({ t: 'settle', id: q.id, pos: q.pos } as Omit<Entry, 'tick'>);
      this.drops.set(q.id, q.rest);
    }
    if (this.drops.size > now.size) {
      const gone = [...this.drops.keys()].filter(id => !now.has(id));
      for (const id of gone) this.drops.delete(id);
      this.add({ t: 'dropsGone', ids: gone } as Omit<Entry, 'tick'>);
    }
    if (w.tiles && w.tiles !== this.tiles) {
      const was = this.tiles!;
      w.tiles.forEach((hp, id) => hp !== was[id] && this.add({ t: 'tile', id, hp } as Omit<Entry, 'tick'>));
      this.tiles = w.tiles;
    }
    for (const q of w.walls) {
      const is = `${Math.ceil(q.hp)} ${Math.round(q.mined * 255)}`;
      if (this.walls.get(q.id) === is) continue;
      this.walls.set(q.id, is);
      this.add({ t: 'wallState', id: q.id, hp: Math.min(q.full, q.hp), mined: q.mined } as Omit<
        Entry,
        'tick'
      >);
    }
  }

  // ---------------------------------------------------------------- snapshots

  /** Lets everyone know where this player is for a while. */
  loud(id: number, ticks: number) {
    this.loudUntil[id] = Math.max(this.loudUntil[id] ?? 0, this.tick + ticks);
  }
  /** Works out who one player may be told about, as bits. */
  private inView(link: Link) {
    const w = this.world,
      ps = w.players,
      me = ps[link.id];
    // With nobody left on your side to play or to watch, you see everyone.
    const over = w.teamOut(me.team);
    let bits = 0;
    for (const q of ps) {
      const id = q.id;
      if (
        over ||
        q.team === me.team ||
        !q.alive ||
        (this.loudUntil[id] ?? 0) > this.tick ||
        this.world.carried(id) >= 0
      ) {
        bits |= 1 << id;
        // Time enough for the next look, so they don't blink out in between.
        link.views[id] = Math.max(link.views[id] ?? 0, this.tick + SIGHT.every + STEP);
        continue;
      }
      // Looking is the slow part, so it is spread out: once seen, someone stays in view for a while.
      const until = link.views[id] ?? 0;
      if (until - this.tick < SIGHT.every && (this.tick / STEP + id) % (SIGHT.every / STEP) === 0) {
        // About how far both could run before word of it gets there.
        const lead = Math.min(5.5, 1.6 + link.rtt * 0.015);
        const mates = ps.filter(m => m !== me && m.alive && m.team === me.team);
        if (
          this.mightSee(me, q, lead) ||
          // In fog and dark a teammate's eyes count as yours, though not for what stands behind something from you.
          ((!me.alive || ((w.fog || w.nightfall) && this.clear(me, q, lead))) &&
            mates.some(m => this.mightSee(m, q, lead)))
        )
          link.views[id] = this.tick + SIGHT.hold;
      }
      if ((link.views[id] ?? 0) > this.tick) bits |= 1 << id;
    }
    return bits >>> 0;
  }
  private mightSee(a: Player, b: Player, lead: number) {
    const w = this.world,
      d = dist(a.pos, b.pos);
    // Gone in glass: nobody is told, however near.
    if (w.glimpse(a, b, d - 2 * lead) < ALLOY.glass.unseen) return false;
    if (d < SIGHT.near) return true;
    if (!w.reaches(a, b, 2 * lead)) return false;
    if (d < SIGHT.loud * w.noise(b) && !w.quiet(b) && !b.crouching && Math.hypot(b.vel.x, b.vel.z) > 2)
      return true;
    return this.clear(a, b, lead);
  }
  /** Whether nothing stands between them, or won't in a moment. */
  private clear(a: Player, b: Player, lead: number) {
    const w = this.world,
      d = Math.max(0.1, dist(a.pos, b.pos));
    const sx = (-(b.pos.z - a.pos.z) / d) * lead,
      sz = ((b.pos.x - a.pos.x) / d) * lead,
      at = (p: Player, k: number, up: number) => v3(p.pos.x + sx * k, p.pos.y + 1.6 + up, p.pos.z + sz * k),
      free = (o: V3, t: V3) => {
        const l = dist(o, t);
        return !raycast(w.boxes, o, v3((t.x - o.x) / l, (t.y - o.y) / l, (t.z - o.z) / l), l);
      };
    for (const up of [0, 1.3])
      for (const [m, n] of [
        [0, 0],
        [1, 1],
        [-1, -1],
        [1, -1],
        [-1, 1],
      ])
        if (free(at(a, m, up), at(b, n, up))) return true;
    return false;
  }

  private snapshot(now: number) {
    this.objects();
    const w = this.world,
      n = this.tick / STEP,
      count = w.players.length;
    const old = this.frames.length >= KEEP ? this.frames.shift()! : null,
      poses = old?.poses ?? new Int32Array(count * POSE);
    for (let i = 0; i < count; i++) {
      const link = this.seats[i].link;
      link?.settle(n);
      writePose(poses, i, w.players[i], w.arena.half, link ? link.credit - link.slack : 0);
    }
    const mask = (this.masked[n % KEEP] ??= new Int32Array(count * POSE));
    for (let i = 0; i < count; i++) maskPose(mask, poses, i);
    const frame: Frame = { n, poses, score: packScore(w, this.tick, id => w.back[id] ?? 0) };
    this.frames.push(frame);
    const selfs = (this.selfs[n % KEEP] = [] as Float32Array[]);
    const shared = new Map<number, Writer>();
    for (const { link } of this.seats) {
      if (!link) continue;
      selfs[link.id] = packSelf(w.players[link.id]);
      // No answer for a second: don't pile more onto a connection that is stuck.
      if (now - link.ackAt > 1000 && n % 6) continue;
      this.encode(link, frame, shared, now);
    }
  }
  private encode(link: Link, now: Frame, shared: Map<number, Writer>, ms: number) {
    const w = this.w.clear(),
      base =
        link.got >= 0 && now.n - link.got < KEEP - 2
          ? this.frames[this.frames.length - 1 - (now.n - link.got)]
          : null;
    w.u(this.o.match, 4).u(now.n & 0xffff, 16);
    w.u(base ? now.n - base.n : 0, 7).u(link.done & 0xffff, 16);
    writeSelf(w, base ? this.selfs[base.n % KEEP][link.id] : null, this.selfs[now.n % KEEP][link.id]);
    // Everyone else's part is the same for all who have the same snapshot to compare with.
    const from = base?.n ?? -1,
      count = this.world.players.length,
      bits = (link.masks[now.n % KEEP] = this.inView(link)),
      before = base ? link.masks[base.n % KEEP] : 0;
    for (let i = 0; i < count; i++) {
      const sees = (bits >>> i) & 1,
        saw = (before >>> i) & 1,
        key = ((from + 1) * 32 + i) * 4 + sees * 2 + saw;
      let one = shared.get(key);
      if (!one) {
        one = new Writer();
        writeOne(
          one,
          base
            ? saw
              ? base.poses
              : this.masked[base.n % KEEP]
            : (this.none ??= new Int32Array(count * POSE)),
          sees ? now.poses : this.masked[now.n % KEEP],
          i,
          base ? now.n - base.n : 0,
          this.world.arena.half,
        );
        shared.set(key, one);
      }
      w.add(one);
    }
    let rest = shared.get(-1 - from - 1);
    if (!rest) {
      rest = new Writer();
      writeInts(rest, base?.score ?? null, now.score);
      shared.set(-1 - from - 1, rest);
    }
    w.add(rest);
    const entries = this.events(link, w);
    const bytes = w.done();
    if (!link.send(now.n, bytes, ms)) {
      // Never left: these entries still need sending.
      link.lost.push(...entries);
      return;
    }
    link.bytes += bytes.length;
    link.packets++;
    link.sent.set(now.n, { at: ms, entries });
  }
  /** New entries, the ones first sent last time once more, and any known to be lost. */
  private events(link: Link, w: Writer): number[] {
    const end = this.first + this.journal.length,
      out: number[] = [];
    let room = ROOM * 8 - w.bits;
    const take = (seq: number) => {
      const e = this.journal[seq - this.first];
      if (!e || (room < e.bits.bits && out.length)) return false;
      room -= e.bits.bits;
      out.push(seq);
      return true;
    };
    if (link.lost.length) {
      const list = [...new Set(link.lost)]
        .filter(s => !link.has.has(s) && s >= link.floor)
        .sort((a, b) => a - b);
      link.lost = [];
      for (const s of list) if (out.length > 60 || !take(s)) link.lost.push(s);
    }
    const again = link.again;
    link.again = link.next;
    while (link.next < end && out.length < 200 && take(link.next)) link.next++;
    for (let s = again; s < link.again; s++) if (!link.has.has(s) && !out.includes(s) && !take(s)) break;
    out.sort((a, b) => a - b);
    // Written as runs of consecutive numbers.
    const runs: number[][] = [];
    for (const s of out) {
      const r = runs[runs.length - 1];
      if (r && r[r.length - 1] === s - 1) r.push(s);
      else runs.push([s]);
    }
    w.v(runs.length, 2);
    for (const r of runs) {
      w.u(r[0] % 2 ** 20, 20).v(r.length, 3);
      for (const s of r) w.add(this.journal[s - this.first].bits);
    }
    return out;
  }

  private acknowledge(link: Link, got: number, mask: number, now: number) {
    const mark = (n: number) => {
      const s = link.sent.get(n);
      if (!s) return;
      link.sent.delete(n);
      for (const e of s.entries) if (e >= link.floor) link.has.add(e);
      if (n === got) link.rtt += (now - s.at - link.rtt) * 0.1;
    };
    mark(got);
    for (let b = 0; b < 32; b++) if ((mask >>> b) & 1) mark(got - 1 - b);
    while (link.has.delete(link.floor)) link.floor++;
    if (got > link.got) {
      link.got = got;
      link.ackAt = now;
    }
    // Anything still unanswered well after newer ones arrived is lost.
    for (const [n, s] of link.sent) {
      if (n >= link.got - 2 && now - s.at < link.rtt * 1.5 + 80) break;
      if (n > link.got) break;
      link.sent.delete(n);
      for (const e of s.entries) if (!link.has.has(e) && e >= link.floor) link.lost.push(e);
    }
    link.onGot(link);
  }
  /** Too far behind to be caught up piece by piece: they need a fresh start. */
  adrift(link: Link) {
    return link.floor < this.first || link.next - link.floor > 5000;
  }
  arrived(link: Link, n: number) {
    return n <= link.got && !link.sent.has(n);
  }
}
const PLAIN = {
  death: 1,
  land: 1,
  forged: 1,
  dig: 1,
  pickup: 1,
  zone: 1,
  post: 1,
  flag: 1,
  crumble: 1,
  alloy: 1,
  smelt: 1,
};
