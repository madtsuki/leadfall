import { randomBytes, randomInt } from 'node:crypto';
import { Host, type Link } from '../src/net/host';
import type { Lanes } from '../src/net/lanes';
import {
  BREAK,
  CODE_LETTERS,
  cleanCode,
  cleanName,
  type Look,
  type MatchOptions,
  matchRules,
  readLook,
  readOptions,
  type RoomState,
  type Seated,
  type ToClient,
  type ToServer,
  VERSION,
} from '../src/net/protocol';
import { EARSHOT, MAX_PIECE, packVoice, VOICE } from '../src/net/voice';
import { load, type MatchMode } from '../src/settings';
import { type Arena, FOUNDRY } from '../src/sim/arena';
import { DT } from '../src/sim/config';
import { decent } from './names';

/** One player's connection, whatever it is made of. */
export interface Conn {
  say: (m: ToClient) => void;
  lanes: Lanes;
  close: () => void;
}
export type MapMaker = (seed: number, players: number, teams: number) => Promise<Arena>;

const STEP_MS = DT * 1000;
/** A dropped player's body stands still this long, then a bot looks after it until they return. */
const STANDIN = 4000,
  /** After this long away their place is given up. */
  GONE = 60_000,
  MAX_ROOMS = 300;

interface Member {
  id: number;
  token: string;
  name: string;
  look: Look;
  conn: Conn | null;
  room: Room | null;
  team: number;
  seat: number;
  link: Link | null;
  awayAt: number;
  askedAt: number;
  voice: boolean;
  mute: Set<number>;
  /** Pieces of speech they may still send, and when that was last counted. */
  breath: number;
  breathAt: number;
}

/** What Quick match puts people into. */
const QUICK: Record<MatchMode, Partial<MatchOptions>> = {
  duel: { mode: 'duel', map: 'new' },
  ffa: { mode: 'ffa', ffa: 8, kills: 15 },
  teams: { mode: 'teams', teams: 2, team: 4, goal: 'kills', teamKills: 30 },
};

class Room {
  phase: RoomState['phase'] = 'lobby';
  members: Member[] = [];
  host: Member | null = null;
  match: Host | null = null;
  number = 0;
  due = 0;
  endAt = 0;
  nextAt = 0;
  emptyAt = 0;
  constructor(
    readonly code: string,
    readonly open: boolean,
    public options: MatchOptions,
    private all: Rooms,
  ) {}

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
    if (this.match && m.link) {
      this.match.leave(m.seat);
      m.link = null;
      m.seat = -1;
      this.tellSeats();
    }
    m.link = null;
  }

  // ---------------------------------------------------------------- matches

  async begin(now: number) {
    if (this.phase === 'building' || this.phase === 'playing') return;
    this.phase = 'building';
    this.nextAt = 0;
    this.tell();
    const { players, teams, rules } = matchRules(this.options),
      seed = randomInt(1, 1e9);
    try {
      const arena =
        this.options.mode === 'duel' && this.options.map === 'foundry'
          ? FOUNDRY
          : await this.all.makeMap(seed, players, this.options.mode === 'ffa' ? 0 : teams);
      // Everyone may have left meanwhile.
      if (!this.members.length) return;
      this.number = (this.number + 1) % 15;
      this.match = new Host({
        match: this.number,
        seed,
        rules: { ...rules, arena },
        skill: this.options.skill,
        onEnd: (winner, stats) => {
          this.endAt = this.all.clock() + 1500;
          for (const m of this.members) m.conn?.say({ t: 'end', winner, stats, next: this.open ? BREAK : 0 });
        },
      });
      this.endAt = 0;
      this.due = this.all.clock();
      this.phase = 'playing';
      for (const m of this.members) {
        m.link = null;
        m.seat = -1;
      }
      for (const m of this.members) if (m.conn) this.seat(m, this.due, true);
      this.tellSeats();
    } catch (e) {
      console.error('map', e);
      this.phase = 'lobby';
      for (const m of this.members) m.conn?.say({ t: 'problem', what: 'buildFailed' });
      if (this.open) this.nextAt = now + 5000;
    }
    this.tell();
  }
  /** Gives someone a body: their own again if they had one, else one a bot was using, in their team. */
  private seat(m: Member, now: number, quiet = false) {
    const g = this.match!,
      { each } = this.teams,
      conn = m.conn,
      back = m.seat >= 0;
    if (!conn || g.over) return;
    if (m.seat < 0) {
      const free = (i: number) => !g.seats[i].link && !this.members.some(q => q !== m && q.seat === i),
        list = g.seats.map((_, i) => i).filter(free);
      m.seat = list.find(i => Math.floor(i / each) === m.team) ?? list[0] ?? -1;
      if (m.seat < 0) return;
      m.team = Math.floor(m.seat / each);
    } else g.leave(m.seat);
    conn.lanes.clear();
    const link: Link = g.join(
      m.seat,
      now,
      (n, b, at) => (m.conn ? m.conn.lanes.send(n, b, at, link.rtt * 1.25 + 25) : false),
      l => m.conn?.lanes.got(n => g.arrived(l, n)),
      back,
    );
    m.link = link;
    conn.say({ t: 'start', start: g.start(link), seats: this.seats(), options: this.options });
    if (!quiet) this.tellSeats();
  }
  private seats(): Seated[] {
    return this.match!.seats.map((_, i) => {
      const m = this.members.find(q => q.seat === i && q.link);
      return { id: m?.id ?? -1, name: m?.name ?? null, look: m?.look ?? null };
    });
  }
  private tellSeats() {
    if (!this.match) return;
    const seats = this.seats();
    for (const m of this.members) m.conn?.say({ t: 'seats', seats });
  }
  resync(m: Member, now: number) {
    if (this.match && this.phase === 'playing') this.seat(m, now);
  }

  /** Passes speech on to whoever is near enough. Only the living are heard, and only by those who want it. */
  voice(m: Member, b: Uint8Array, now: number) {
    const g = this.match;
    if (!g || !m.link || !m.voice || b.length < 5 || b.length > MAX_PIECE) return;
    m.breath = Math.min(25, m.breath + ((now - m.breathAt) / 1000) * 55);
    m.breathAt = now;
    if (m.breath < 1) return;
    m.breath--;
    const from = g.world.players[m.seat];
    if (!from.alive) return;
    const out = packVoice(b[1] | (b[2] << 8), b.subarray(3), m.seat);
    for (const q of this.members) {
      if (q === m || !q.conn || !q.link || !q.voice || q.mute.has(m.id)) continue;
      const to = g.world.players[q.seat].pos;
      if (Math.hypot(to.x - from.pos.x, to.y - from.pos.y, to.z - from.pos.z) < EARSHOT)
        q.conn.lanes.loose(out, now);
    }
  }

  /** Runs the match up to now. Returns when it next needs attention. */
  run(now: number) {
    const g = this.match;
    if (!g) return Infinity;
    // Too far behind to make up: let that time go instead of falling further back.
    if (now - this.due > 250) this.due = now - STEP_MS;
    while (this.due <= now) {
      g.step(now);
      this.due += STEP_MS;
    }
    for (const m of this.members) if (m.link && m.conn && g.adrift(m.link)) this.seat(m, now);
    if (this.endAt && now >= this.endAt) {
      this.match = null;
      this.endAt = 0;
      this.phase = this.open ? 'results' : 'lobby';
      for (const m of this.members) {
        m.link = null;
        m.seat = -1;
      }
      this.nextAt = this.open ? now + (BREAK - 1.5) * 1000 : 0;
      this.tell();
    }
    return this.due;
  }
  /** A few times a second: who has been away too long, and what is due to start. */
  tend(now: number) {
    for (const m of [...this.members]) {
      if (m.conn) continue;
      if (now - m.awayAt > GONE) this.all.forget(m);
      else if (this.match && m.link && now - m.awayAt > STANDIN) {
        // Their seat stays theirs: only the body is looked after.
        this.match.leave(m.seat);
        m.link = null;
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
    readonly makeMap: MapMaker,
    readonly clock: () => number,
  ) {}

  /** A new connection. What it returns handles everything that arrives on it. */
  connect(conn: Conn) {
    let me: Member | null = null;
    return {
      hear: (m: ToServer) => {
        const now = this.clock();
        if (m.t === 'hello') {
          if (me) return;
          if (m.v !== VERSION) {
            conn.say({ t: 'problem', what: 'version' });
            return;
          }
          if (!decent(cleanName(m.name))) {
            conn.say({ t: 'problem', what: 'name' });
            return;
          }
          const old = typeof m.token === 'string' ? this.members.get(m.token) : undefined;
          if (old) {
            // The same player again, after a drop or in another tab. The newest connection wins.
            const was = old.conn;
            old.conn = null;
            was?.say({ t: 'problem', what: 'replaced' });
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
        if (b[0] === VOICE) {
          if (me?.conn === conn) me.room?.voice(me, b, this.clock());
          return;
        }
        const g = me?.room?.match;
        if (g && me!.link && me!.conn === conn) g.receive(me!.link, b, this.clock());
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
      say = (x: ToClient) => me.conn?.say(x);
    switch (m.t) {
      case 'quick': {
        if (!(m.mode in QUICK)) return;
        this.leave(me);
        // The busiest match that still has a place, so people end up together.
        const best = [...this.rooms.values()]
          .filter(r => r.open && r.options.mode === m.mode && r.members.length < r.size)
          .sort((a, b) => b.members.length - a.members.length)[0];
        const to = best ?? this.make(true, readOptions(QUICK[m.mode], this.base));
        if (to) to.enter(me, now);
        else say({ t: 'problem', what: 'busy' });
        return;
      }
      case 'create': {
        this.leave(me);
        const r = this.make(false, readOptions(m.options, this.base));
        if (r) r.enter(me, now);
        else say({ t: 'problem', what: 'busy' });
        return;
      }
      case 'join': {
        const r = this.rooms.get(cleanCode(m.code));
        if (!r) return say({ t: 'problem', what: 'notFound' });
        if (r === room) return room.tell();
        if (r.members.length >= r.size) return say({ t: 'problem', what: 'full' });
        this.leave(me);
        r.enter(me, now);
        return;
      }
      case 'leave':
        this.leave(me);
        return say({ t: 'room', room: null });
      case 'options': {
        if (!room || room.host !== me || room.open || room.phase !== 'lobby') return;
        const next = readOptions(m.options, room.options);
        if (matchRules(next).players < room.members.length) {
          say({ t: 'problem', what: 'tooSmall' });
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
        if (room?.match && now - me.askedAt > 500) {
          me.askedAt = now;
          say({ t: 'stats', stats: room.match.world.stats });
        }
        return;
      case 'voice':
        me.voice = m.on === true;
        me.mute = new Set(Array.isArray(m.mute) ? m.mute.filter(Number.isInteger).slice(0, 100) : []);
        return;
      case 'again':
        if (room && now - me.askedAt > 500) {
          me.askedAt = now;
          room.resync(me, now);
        }
        return;
    }
  }

  private make(open: boolean, options: MatchOptions) {
    if (this.rooms.size >= MAX_ROOMS) return null;
    let code;
    do code = Array.from({ length: 5 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
    while (this.rooms.has(code));
    const r = new Room(code, open, options, this);
    this.rooms.set(code, r);
    return r;
  }
  private leave(m: Member) {
    const r = m.room;
    r?.exit(m);
    if (r && !r.members.length) this.rooms.delete(r.code);
  }
  forget(m: Member) {
    this.leave(m);
    this.members.delete(m.token);
  }

  /** Steps every match that is due. Returns the time the next one is, or Infinity. */
  run() {
    const now = this.clock();
    let next = Infinity;
    for (const r of this.rooms.values()) {
      try {
        next = Math.min(next, r.run(now));
      } catch (e) {
        // One broken match must not take the others down with it.
        console.error('match', r.code, e);
        r.match = null;
        r.phase = 'lobby';
        for (const m of r.members) m.conn?.say({ t: 'problem', what: 'buildFailed' });
        r.tell();
      }
    }
    return next;
  }
  tend() {
    const now = this.clock();
    for (const r of this.rooms.values()) {
      r.tend(now);
      if (!r.done(now)) continue;
      for (const m of [...r.members]) this.forget(m);
      this.rooms.delete(r.code);
    }
  }
  get people() {
    return [...this.members.values()].filter(m => m.conn).length;
  }
}
