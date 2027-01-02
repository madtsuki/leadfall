import { randomBytes, randomInt } from 'node:crypto';
import type { NavGrid } from '../src/ai/nav';
import { Reader, unwrap } from '../src/net/bits';
import type { Lanes } from '../src/net/lanes';
import {
  BREAK,
  CODE_LETTERS,
  cleanChat,
  cleanCode,
  cleanName,
  type Look,
  type MatchOptions,
  mapOf,
  matchRules,
  type Problem,
  QUICK,
  readLook,
  readOptions,
  type RoomState,
  type Seated,
  type ToClient,
  type ToServer,
  VERSION,
} from '../src/net/protocol';
import { hears, MAX_PIECE, packSpeech, VOICE, Whereabouts } from '../src/net/voice';
import type { Stats } from '../src/sim/stats';
import { load } from '../src/settings';
import type { Arena } from '../src/sim/arena';
import type { RoomLimits } from './config';
import type { Log } from './log';
import { decent, mild } from './names';
import type { FromPit } from './pit';
import type { Pool, Ring } from './pool';
import { Tally } from './tally';
import { count, timed, took } from './telemetry';

/** One player's connection, whatever it is made of. */
export interface Conn {
  say: (m: ToClient) => void;
  lanes: Lanes;
  close: () => void;
  /** The address it comes from, for sharing the server out. */
  place?: string;
}
/** A finished map, and where bots can walk on it. */
export interface Plan {
  arena: Arena;
  grid: NavGrid;
}
export type MapMaker = (seed: number, players: number, teams: number) => Promise<Plan>;

/** A dropped player's body stands still this long, then a bot looks after it until they return. */
const STANDIN = 4000,
  /** After this long away their place is given up. */
  GONE = 60_000,
  /** Maps being built for one address at a time. */
  MAX_BUILDS = 2,
  /** Lines of chat one player may send at once, and how long until they may send another. */
  CHATS = 4,
  CHAT_EVERY = 1500;

/** Tells one player why something didn't happen. */
const problem = (to: Conn | null, what: Problem) => to?.say({ t: 'problem', what });

interface Member {
  id: number;
  token: string;
  name: string;
  look: Look;
  conn: Conn | null;
  room: Room | null;
  team: number;
  seat: number;
  link: Line | null;
  awayAt: number;
  askedAt: number;
  voice: boolean;
  mute: Set<number>;
  /** Pieces of speech they may still send, and when that was last counted. */
  breath: number;
  breathAt: number;
  /** The same for lines of chat. */
  chats: number;
  chatAt: number;
}

/** One player's line to the match they are in: what was sent down it and what is known to have arrived. */
class Line {
  rtt = 60;
  private sent = new Map<number, number>();
  private newest = 0;
  private got = -1;
  private mask = 0;
  /** Nothing is passed on until the match has said how it stands. */
  open = false;
  constructor(readonly match: number) {}

  send(lanes: Lanes, n: number, b: Uint8Array, now: number) {
    this.newest = Math.max(this.newest, n);
    this.sent.set(n, now);
    if (this.sent.size > 300) this.sent.delete(this.sent.keys().next().value!);
    lanes.send(n, b, now, this.rtt * 1.25 + 25);
  }
  /** Every message from a player starts with what has reached them. */
  heard(b: Uint8Array, lanes: Lanes, now: number) {
    const r = new Reader(b);
    if (r.u(4) !== this.match || !r.flag()) return;
    const got = unwrap(r.u(16), this.newest, 16),
      mask = r.u(32);
    if (got <= this.got || got > this.newest) return;
    const at = this.sent.get(got);
    if (at !== undefined) this.rtt += (now - at - this.rtt) * 0.1;
    this.got = got;
    this.mask = mask;
    lanes.got(
      n =>
        n === this.got ||
        (n < this.got && (this.got - n > 32 || ((this.mask >>> (this.got - 1 - n)) & 1) === 1)),
    );
  }
}

/** A match being played somewhere else, as its room sees it. */
interface Playing {
  id: number;
  ring: Ring;
  over: boolean;
  /** When it began, by the rooms' clock. */
  at: number;
  seats: number;
  where: Whereabouts;
}

class Room {
  phase: RoomState['phase'] = 'lobby';
  members: Member[] = [];
  host: Member | null = null;
  match: Playing | null = null;
  number = 0;
  endAt = 0;
  nextAt = 0;
  emptyAt = 0;
  private byeAt = 0;
  /** How the last match ended, until the next one starts: for whoever was cut off when it was said. */
  private ended: { winner: number; stats: Stats[]; at: number } | null = null;
  constructor(
    readonly code: string,
    readonly open: boolean,
    public options: MatchOptions,
    private all: Rooms,
    readonly place: string,
  ) {}

  /** What kind of match this is, for counting them. */
  private get facts() {
    return { mode: this.options.mode, public: this.open };
  }
  get size() {
    return matchRules(this.options).players;
  }
  private get teams() {
    const r = matchRules(this.options);
    return { n: r.teams, each: r.players / r.teams };
  }
  private inTeam(t: number, except?: Member) {
    return this.members.filter(m => m.team === t && m !== except).length;
  }
  /** Everyone needs a team with room in it, whatever the settings were changed to. */
  settle() {
    const { n, each } = this.teams;
    for (const m of this.members) {
      const before = this.members.slice(0, this.members.indexOf(m)).filter(q => q.team === m.team).length;
      if (m.team >= 0 && m.team < n && before < each) continue;
      m.team = -1;
    }
    for (const m of this.members) {
      if (m.team >= 0) continue;
      let best = 0;
      for (let t = 1; t < n; t++) if (this.inTeam(t) < this.inTeam(best)) best = t;
      m.team = best;
    }
  }
  tell() {
    for (const m of this.members)
      m.conn?.say({
        t: 'room',
        room: {
          code: this.code,
          open: this.open,
          phase: this.phase,
          you: m.id,
          host: this.host?.id ?? -1,
          options: this.options,
          players: this.members.map(q => ({ id: q.id, name: q.name, team: q.team, here: !!q.conn })),
        },
      });
  }

  private tellAll(m: ToClient) {
    for (const q of this.members) q.conn?.say(m);
  }
  private seatless() {
    for (const m of this.members) {
      m.link = null;
      m.seat = -1;
    }
  }

  enter(m: Member, now: number) {
    m.room = this;
    m.team = m.seat = -1;
    this.members.push(m);
    this.host ??= m;
    this.emptyAt = 0;
    this.settle();
    if (this.match) this.seat(m, now);
    this.tell();
    if (this.open && this.phase === 'lobby') void this.begin(now);
  }
  exit(m: Member) {
    this.unseat(m);
    this.members = this.members.filter(q => q !== m);
    m.room = null;
    if (this.host === m) this.host = this.members.find(q => q.conn) ?? this.members[0] ?? null;
    this.tell();
  }
  private unseat(m: Member) {
    if (!this.match || !m.link) return;
    this.standIn(m);
    m.seat = -1;
    this.tellSeats();
  }
  /** Leaves their body to a bot. */
  private standIn(m: Member) {
    this.match!.ring.send({ t: 'leave', id: this.match!.id, seat: m.seat });
    m.link = null;
  }

  // ---------------------------------------------------------------- matches

  async begin(now: number) {
    if (this.phase === 'building' || this.phase === 'playing') return;
    const stop = (what: 'restarting' | 'busy') => {
      count('match.refused', { ...this.facts, why: what });
      this.tellAll({ t: 'problem', what });
      if (this.open) this.nextAt = now + 5000;
    };
    if (this.all.closing) return stop('restarting');
    const { players, teams, rules } = matchRules(this.options),
      ring = this.all.building(this.place) >= MAX_BUILDS ? null : this.all.pool.pick(players);
    if (!ring) return stop('busy');
    this.phase = 'building';
    this.nextAt = 0;
    this.tell();
    const seed = randomInt(1, 1e9);
    try {
      // Strangers take turns on the two duel maps.
      const made =
        this.open && this.options.mode === 'duel'
          ? (['foundry', 'anvil'] as const)[this.number % 2]
          : mapOf(this.options);
      const plan = made
        ? null
        : await this.all.build(this.place, seed, players, this.options.mode === 'ffa' ? 0 : teams);
      // Everyone may have left meanwhile.
      if (!this.members.length) return;
      if (this.all.closing) return this.goodbye();
      this.number = (this.number + 1) % 15;
      const where = Whereabouts.of(players),
        id = this.all.register(this);
      ring.send({
        t: 'open',
        id,
        match: this.number,
        seed,
        rules,
        skill: this.options.skill,
        arena: made ?? plan!.arena,
        grid: plan?.grid ?? null,
        where: where.data,
      });
      this.match = { id, ring, over: false, at: this.all.clock(), seats: players, where };
      this.endAt = 0;
      this.ended = null;
      this.phase = 'playing';
      this.seatless();
      for (const m of this.members) if (m.conn) this.seat(m, now, true);
      this.tellSeats();
      count('match.started', this.facts);
      this.all.log.debug('match started', { match: id, mode: this.options.mode, players, seed });
    } catch (error) {
      this.all.log.error('match not started', { mode: this.options.mode, players, seed, error });
      this.broke(now);
      return;
    }
    this.tell();
  }
  /** The match can't go on. */
  broke(now: number) {
    this.shut();
    this.phase = 'lobby';
    this.tellAll({ t: 'problem', what: 'buildFailed' });
    if (this.open) this.nextAt = now + 5000;
    this.tell();
  }
  /** Stops playing, whatever happens to the room. */
  shut() {
    if (this.match) this.all.unregister(this.match);
    this.match = null;
    this.endAt = 0;
    this.seatless();
  }
  /** Gives someone a body: their own again if they had one, else one a bot was using, in their team. */
  private seat(m: Member, _now: number, quiet = false) {
    const g = this.match!,
      { each } = this.teams,
      back = m.seat >= 0;
    if (!m.conn || g.over) return;
    if (m.seat < 0) {
      const list = Array.from({ length: g.seats }, (_, i) => i).filter(
        i => !this.members.some(q => q !== m && q.seat === i),
      );
      m.seat = list.find(i => Math.floor(i / each) === m.team) ?? list[0] ?? -1;
      if (m.seat < 0) return;
      m.team = Math.floor(m.seat / each);
    }
    m.link = new Line(this.number);
    g.ring.send({ t: 'join', id: g.id, seat: m.seat, who: m.id, back });
    if (!quiet) this.tellSeats();
  }
  /** Something about this room's match, from wherever it is played. */
  hear(m: Exclude<FromPit, { t: 'snaps' | 'load' }>, now: number) {
    if (m.t === 'broke') {
      count('match.broke', this.facts);
      this.all.log.error('match broke', { match: m.id, error: m.error });
      return this.broke(now);
    }
    if (m.t === 'end') {
      this.match!.over = true;
      count('match.ended', this.facts);
      took('match.length', now - this.match!.at, this.facts);
      this.endAt = now + 1500;
      this.ended = { winner: m.winner, stats: m.stats, at: now };
      for (const q of this.members) this.tellEnd(q, now);
      return;
    }
    const to = this.members.find(q => q.id === m.who);
    if (!to?.conn || !to.link) return;
    if (m.t === 'stats') return to.conn.say({ t: 'stats', stats: m.stats });
    to.conn.lanes.clear();
    to.link = new Line(this.number);
    to.link.open = true;
    to.conn.say({ t: 'start', start: m.start, seats: this.seats(), options: this.options });
  }
  private tellEnd(m: Member, now: number) {
    if (!this.ended) return;
    const { winner, stats, at } = this.ended,
      // None left isn't the same as none coming, which is what 0 means.
      next = this.open && !this.all.closing ? Math.max(1, Math.round(BREAK - (now - at) / 1000)) : 0;
    m.conn?.say({ t: 'end', winner, stats, next });
  }
  snap(who: number, n: number, b: Uint8Array, now: number) {
    const m = this.members.find(q => q.id === who);
    if (m?.conn && m.link?.open) m.link.send(m.conn.lanes, n, b, now);
  }
  play(m: Member, b: Uint8Array, now: number) {
    const g = this.match;
    if (!g || !m.link || !m.conn) return;
    m.link.heard(b, m.conn.lanes, now);
    g.ring.send({ t: 'play', id: g.id, seat: m.seat, who: m.id, b });
  }
  private seats(): Seated[] {
    return Array.from({ length: this.match!.seats }, (_, i) => {
      const m = this.members.find(q => q.seat === i && q.link);
      return { id: m?.id ?? -1, name: m?.name ?? null, look: m?.look ?? null };
    });
  }
  private tellSeats() {
    if (!this.match) return;
    this.tellAll({ t: 'seats', seats: this.seats() });
  }
  resync(m: Member, now: number) {
    if (this.ended) this.tellEnd(m, now);
    else if (this.match && this.phase === 'playing') this.seat(m, now);
  }

  /**
   * Passes speech on to those who want it. In a fight that is whoever is near enough to someone living, and the two
   * sides of a kill. In the lobby, between rounds and after the match it is everyone in the room.
   */
  voice(m: Member, b: Uint8Array, now: number) {
    const g = this.match;
    if (!m.voice || b.length < 5 || b.length > MAX_PIECE) return;
    m.breath = Math.min(25, m.breath + ((now - m.breathAt) / 1000) * 55);
    m.breathAt = now;
    if (m.breath < 1) return;
    m.breath--;
    const fight = g && !g.over && g.where.fighting ? g : null;
    if (fight) {
      if (!m.link) return;
      if (fight.where.at(m.seat).alive) fight.ring.send({ t: 'loud', id: fight.id, seat: m.seat });
    }
    const pack = (direct: boolean) => packSpeech(m.id, direct, b[1] | (b[2] << 8), b.subarray(3));
    for (const q of this.members) {
      if (q === m || !q.conn || !q.voice || q.mute.has(m.id)) continue;
      const how = !fight ? 'direct' : q.link && hears(fight.where, m.seat, q.seat);
      if (how) q.conn.lanes.loose(pack(how === 'direct'), now);
    }
  }

  /** Passes on a line of chat to everyone in the room. Its writer gets it back too, as the others see it. */
  chat(m: Member, from: unknown, now: number) {
    const text = cleanChat(from);
    if (!text) return;
    m.chats = Math.min(CHATS, m.chats + (now - m.chatAt) / CHAT_EVERY);
    m.chatAt = now;
    if (m.chats < 1) return m.conn?.say({ t: 'slow' });
    m.chats--;
    this.tellAll({ t: 'chat', id: m.id, text: mild(text) });
  }

  /** Moves on once the end of a match has been seen. */
  wind(now: number) {
    if (!this.endAt || now < this.endAt) return;
    this.shut();
    this.phase = this.open && !this.all.closing ? 'results' : 'lobby';
    this.nextAt = this.phase === 'results' ? now + (BREAK - 1.5) * 1000 : 0;
    // Long enough to read the results.
    if (this.all.closing) this.byeAt = now + 15_000;
    this.tell();
  }
  /** Sends everyone off, to come back on a server that is staying. */
  goodbye() {
    for (const m of [...this.members]) this.all.goodbye(m);
  }
  /** A few times a second: who has been away too long, and what is due to start. */
  tend(now: number) {
    for (const m of [...this.members]) {
      if (m.conn) continue;
      if (now - m.awayAt > GONE) this.all.forget(m);
      else if (this.match && m.link && now - m.awayAt > STANDIN) {
        // Their seat stays theirs: only the body is looked after.
        this.standIn(m);
        this.tellSeats();
      }
    }
    if (this.host && !this.host.conn && now - this.host.awayAt > STANDIN) {
      const next = this.members.find(q => q.conn);
      if (next) {
        this.host = next;
        this.tell();
      }
    }
    if (this.byeAt && now >= this.byeAt) return this.goodbye();
    const here = this.members.some(m => m.conn);
    if (here) this.emptyAt = 0;
    else this.emptyAt ||= now;
    if (this.nextAt && now >= this.nextAt && here) void this.begin(now);
  }
  /** Nobody has been here for a while. */
  done(now: number) {
    return !this.members.length || (this.emptyAt > 0 && now - this.emptyAt > GONE);
  }
}

/** Every room on this server. Knows nothing about sockets. */
export class Rooms {
  rooms = new Map<string, Room>();
  private members = new Map<string, Member>();
  private ids = 1;
  private base = load(null, false);

  constructor(
    private makeMap: MapMaker,
    readonly clock: () => number,
    readonly pool: Pool,
    private limits: RoomLimits,
    readonly log: Log,
  ) {
    pool.hear = m => {
      const now = this.clock();
      if (m.t === 'snaps') for (const [id, who, n, b] of m.list) this.playing.get(id)?.snap(who, n, b, now);
      else if (m.t !== 'load') this.playing.get(m.id)?.hear(m, now);
    };
  }

  private playing = new Map<number, Room>();
  private matches = 0;
  register(r: Room) {
    this.playing.set(++this.matches, r);
    return this.matches;
  }
  unregister(g: Playing) {
    this.playing.delete(g.id);
    g.ring.send({ t: 'close', id: g.id });
  }
  /** Matches being played. */
  get live() {
    return this.playing.size;
  }

  private builds = new Tally();
  building(place: string) {
    return this.builds.of(place);
  }
  async build(place: string, seed: number, players: number, teams: number) {
    this.builds.add(place);
    try {
      return await timed('build map', { players, teams, seed }, () => this.makeMap(seed, players, teams));
    } finally {
      this.builds.drop(place);
    }
  }

  /** The server is about to be replaced: matches being played finish, and no more start. */
  closing = false;
  close() {
    if (this.closing) return;
    this.closing = true;
    for (const m of [...this.members.values()])
      if (m.room?.phase === 'playing') m.conn?.say({ t: 'closing' });
      else if (m.room?.phase !== 'building') this.goodbye(m);
  }
  /** The last thing one player hears, or everyone. */
  goodbye(only?: Member) {
    for (const m of only ? [only] : [...this.members.values()]) {
      const { conn } = m;
      m.conn = null;
      problem(conn, 'restarted');
      conn?.close();
      this.forget(m);
    }
  }

  /** A new connection. What it returns handles everything that arrives on it. */
  connect(conn: Conn) {
    let me: Member | null = null;
    return {
      hear: (m: ToServer) => {
        const now = this.clock();
        if (m.t === 'hello') {
          if (me) return;
          if (m.v !== VERSION) return problem(conn, 'version');
          if (!decent(cleanName(m.name))) return problem(conn, 'name');
          const old = typeof m.token === 'string' ? this.members.get(m.token) : undefined;
          if (old) {
            // The same player again, after a drop or in another tab. The newest connection wins.
            const was = old.conn;
            old.conn = null;
            problem(was, 'replaced');
            was?.close();
            me = old;
          } else {
            me = {
              id: this.ids++,
              token: randomBytes(18).toString('base64url'),
              name: '',
              look: readLook(undefined),
              conn: null,
              room: null,
              team: -1,
              seat: -1,
              link: null,
              awayAt: 0,
              askedAt: 0,
              voice: false,
              mute: new Set(),
              breath: 0,
              breathAt: 0,
              chats: CHATS,
              chatAt: 0,
            };
            this.members.set(me.token, me);
          }
          me.conn = conn;
          me.name = cleanName(m.name) || `Player ${me.id % 1000}`;
          me.look = readLook(m.look as unknown as Record<string, unknown>);
          conn.say({ t: 'hi', token: me.token, back: !!me.room });
          if (me.room) {
            me.room.resync(me, now);
            me.room.tell();
          }
          return;
        }
        if (me && me.conn === conn) this.ask(me, m, now);
      },
      play: (b: Uint8Array) => {
        if (me?.conn !== conn) return;
        if (b[0] === VOICE) me.room?.voice(me, b, this.clock());
        else me.room?.play(me, b, this.clock());
      },
      gone: () => {
        if (!me || me.conn !== conn) return;
        me.conn = null;
        me.awayAt = this.clock();
        if (me.room) me.room.tell();
        else this.members.delete(me.token);
      },
      token: () => me?.token,
    };
  }

  private ask(me: Member, m: ToServer, now: number) {
    const room = me.room,
      no = (what: Problem) => problem(me.conn, what);
    // Asked for again at once: the first answer will do.
    const tooSoon = () => {
      if (now - me.askedAt <= 500) return true;
      me.askedAt = now;
      return false;
    };
    /** Into a room, if there was place for one. */
    const settleIn = (r: Room | null) => (r ? r.enter(me, now) : no('busy'));
    switch (m.t) {
      case 'quick': {
        if (!(m.mode in QUICK)) return;
        if (this.closing) return no('restarting');
        this.leave(me);
        // The busiest match that still has a place, so people end up together.
        const best = [...this.rooms.values()]
          .filter(r => r.open && r.options.mode === m.mode && r.members.length < r.size)
          .sort((a, b) => b.members.length - a.members.length)[0];
        return settleIn(best ?? this.make(true, readOptions(QUICK[m.mode], this.base), me));
      }
      case 'create':
        if (this.closing) return no('restarting');
        this.leave(me);
        return settleIn(this.make(false, readOptions(m.options, this.base), me));
      case 'join': {
        const r = this.rooms.get(cleanCode(m.code));
        if (!r) return no('notFound');
        if (r === room) return room.tell();
        if (r.members.length >= r.size) return no('full');
        this.leave(me);
        r.enter(me, now);
        return;
      }
      case 'leave':
        this.leave(me);
        return me.conn?.say({ t: 'room', room: null });
      case 'options': {
        if (!room || room.host !== me || room.open || room.phase !== 'lobby') return;
        const next = readOptions(m.options, room.options);
        if (matchRules(next).players < room.members.length) {
          no('tooSmall');
          return room.tell();
        }
        room.options = next;
        room.settle();
        return room.tell();
      }
      case 'team': {
        if (!room || room.phase !== 'lobby') return;
        const r = matchRules(room.options),
          t = m.team;
        if (!Number.isInteger(t) || t < 0 || t >= r.teams) return;
        if (room.members.filter(q => q !== me && q.team === t).length >= r.players / r.teams) return;
        me.team = t;
        return room.tell();
      }
      case 'begin':
        if (room && room.host === me && !room.open) void room.begin(now);
        return;
      case 'stats':
        if (room?.match && !tooSoon()) room.match.ring.send({ t: 'stats', id: room.match.id, who: me.id });
        return;
      case 'voice':
        me.voice = m.on === true;
        me.mute = new Set(Array.isArray(m.mute) ? m.mute.filter(Number.isInteger).slice(0, 100) : []);
        return;
      case 'chat':
        return room?.chat(me, m.text, now);
      case 'again':
        if (room && !tooSoon()) room.resync(me, now);
        return;
    }
  }

  private make(open: boolean, options: MatchOptions, by: Member) {
    const place = by.conn?.place ?? '',
      theirs = place ? [...this.rooms.values()].filter(r => r.place === place).length : 0;
    if (this.rooms.size >= this.limits.max || theirs >= this.limits.perIp) return null;
    let code;
    do code = Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (this.rooms.has(code));
    const r = new Room(code, open, options, this, place);
    this.rooms.set(code, r);
    return r;
  }
  private leave(m: Member) {
    const r = m.room;
    r?.exit(m);
    if (r && !r.members.length) this.drop(r);
  }
  private drop(r: Room) {
    r.shut();
    this.rooms.delete(r.code);
  }
  forget(m: Member) {
    this.leave(m);
    this.members.delete(m.token);
  }

  /** Plays what is due here, if anything is. Returns when that is next, or Infinity. */
  run() {
    const next = this.pool.run(),
      now = this.clock();
    for (const r of this.rooms.values()) r.wind(now);
    return next;
  }
  tend() {
    const now = this.clock();
    for (const r of this.rooms.values()) {
      r.tend(now);
      if (!r.done(now)) continue;
      for (const m of [...r.members]) this.forget(m);
      this.drop(r);
    }
  }
  get people() {
    return [...this.members.values()].filter(m => m.conn).length;
  }
}
