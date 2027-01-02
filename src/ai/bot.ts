import { isDeep, raycast } from '../sim/arena';
import { type Alloy, ALLOYS } from '../sim/alloys';
import { MELEE, MOVE, TILE, WEAPONS, type WeaponId, ZONE } from '../sim/config';
import {
  add,
  anglesOf,
  clamp,
  copy,
  dirFrom,
  dist,
  norm,
  rng,
  sub,
  type V3,
  v3,
  wrapAngle,
} from '../sim/math';
import { groundFor, type Perch } from './ground';
import { habitsFor } from './habits';
import { type News, type Side, sideFor } from './intel';
import { type Nav, navFor } from './nav';
import { headOff, type Member, type Order, squadFor } from './squad';
import { type TileNav, tileNavFor } from './tileNav';
import { chestOf, emptyInput, eyeOf, headOf, type Input, type Player, type World } from '../sim/world';

export interface Skill {
  reaction: number; // seconds before it responds to seeing you
  lag: number; // seconds behind the target its aim trails
  turn: number; // aim tracking rate
  error: number; // aim wobble, radians
  settle: number; // seconds of keeping you in sight before its aim is at its best
  head: number; // chance of going for the head
  strafe: number; // seconds between direction changes
  walls: number; // chance to throw up cover when badly hurt
  trigger: number; // fraction of the time it holds fire while on target
  close: number; // metres it tries to keep when using a shotgun
  tech: number; // how readily it uses player tricks: crouching mid-fight, sliding in and out
  view: number; // how far to either side it notices anyone, radians
  swing: number; // the fastest it can turn, radians a second
  lost: number; // seconds to work out that it is being shot from somewhere it can't see
  guess: number; // how wrong its first idea of where from can be, radians
  jab: number; // seconds from deciding to hit out to the blow, give or take
  gauge: number; // how far out it can be about what is in arm's reach, as a share of it
  wits: number; // how well it picks its ground, plans ahead, reads people and works with its side
}
export const SKILLS: Record<'easy' | 'normal' | 'hard', Skill> = {
  easy: {
    reaction: 0.75,
    lag: 0.26,
    turn: 3.6,
    error: 0.17,
    settle: 2.6,
    head: 0,
    strafe: 1.5,
    walls: 0.05,
    trigger: 0.35,
    close: 9,
    tech: 0.08,
    view: 0.85,
    swing: 3.4,
    lost: 0.75,
    guess: 0.95,
    jab: 0.3,
    gauge: 0.3,
    wits: 0.15,
  },
  normal: {
    reaction: 0.5,
    lag: 0.19,
    turn: 5.5,
    error: 0.14,
    settle: 1.8,
    head: 0.05,
    strafe: 1.05,
    walls: 0.2,
    trigger: 0.42,
    close: 7.5,
    tech: 0.4,
    view: 0.95,
    swing: 4.6,
    lost: 0.5,
    guess: 0.65,
    jab: 0.16,
    gauge: 0.2,
    wits: 0.5,
  },
  hard: {
    reaction: 0.26,
    lag: 0.1,
    turn: 10,
    error: 0.045,
    settle: 0.9,
    head: 0.25,
    strafe: 0.65,
    walls: 0.45,
    trigger: 0.85,
    close: 5,
    tech: 0.9,
    view: 1.1,
    swing: 8,
    lost: 0.25,
    guess: 0.3,
    jab: 0.09,
    gauge: 0.1,
    wits: 0.95,
  },
};

/** How a bot likes to play. Skill says how well it does it. */
export interface Style {
  guns: WeaponId[]; // what it opens with, picked at random
  sniper: boolean; // saves up for one
  range: number; // metres it fights at with anything but a shotgun
  crowd: number; // times the usual shotgun distance
  crouch: number; // how often it ducks while shooting, times the skill's `tech`
  slide: number; // how often it slides, likewise
  charge: number; // chance to sprint in when far away
  strafe: number; // times the skill's time between direction changes
  jump: number; // chance to jump on a direction change
  walls: number; // times the skill's chance to cast cover
  wallAt: number; // health at which it starts thinking of cover
  wallRest: number; // seconds between walls
  heal: number; // health it backs off at
  watch: number; // times the usual quickness to notice people, and how widely it looks
  alloys: Alloy[]; // what it likes to buy, when the match has them
  patient: number; // 0 would always sooner go in, 1 sooner wait for them
}
const PLAIN: Style = {
  guns: ['smg', 'smg', 'shotgun'],
  sniper: false,
  range: 11,
  crowd: 1,
  crouch: 0.5,
  slide: 0.5,
  charge: 0,
  strafe: 1,
  jump: 0.18,
  walls: 1,
  wallAt: 50,
  wallRest: 12,
  heal: 45,
  watch: 1,
  alloys: [...ALLOYS],
  patient: 0.5,
};
export const STYLES = {
  /** Shotgun, slides into your face, backs off late. */
  rusher: {
    ...PLAIN,
    guns: ['shotgun', 'shotgun', 'smg'],
    range: 6,
    crowd: 1,
    crouch: 0.3,
    slide: 1,
    charge: 0.6,
    walls: 0.3,
    heal: 30,
    alloys: ['quicksilver', 'lodestone', 'plate'],
    patient: 0.1,
  },
  /** Keeps far away, ducks between shots, buys a sniper when it can. */
  marksman: {
    ...PLAIN,
    guns: ['smg', 'shotgun'],
    sniper: true,
    range: 17,
    crouch: 1,
    slide: 0.2,
    strafe: 1.5,
    jump: 0.04,
    heal: 55,
    watch: 1.35,
    alloys: ['glass', 'plate', 'furnace'],
    patient: 0.9,
  },
  /** Casts cover early and often, and heals behind it. */
  builder: {
    ...PLAIN,
    range: 12,
    crouch: 0.7,
    slide: 0.3,
    walls: 3,
    wallAt: 80,
    wallRest: 6,
    heal: 60,
    alloys: ['mason', 'plate', 'lodestone'],
    patient: 0.75,
  },
  /** Never holds still: quick turns, jumps and slides at middle distance. */
  skirmisher: {
    ...PLAIN,
    guns: ['smg', 'smg', 'shotgun'],
    range: 9,
    crouch: 0.6,
    slide: 0.9,
    charge: 0.3,
    strafe: 0.8,
    jump: 0.3,
    alloys: ['furnace', 'quicksilver', 'lodestone'],
    patient: 0.3,
  },
} satisfies Record<string, Style>;

/** How much of its usual wobble a bot has behind a sniper. */
const STEADY = 0.22;
/** Seconds it keeps looking round after a hit or a shot from out of sight. */
const WARY = 2.6;
/** How far from the way it is running it looks round at a noise, in radians: any further and it would run backwards. */
const ASIDE = 1.2;
/** Metres from home where a hurt flag carrier runs on rather than stopping to heal. */
const NEARLY = 16;
/** Metres at which it notices someone behind it anyway. */
const TOUCH = 2;
/** Metres from which it may run straight at somebody. */
const CHARGE = 15;

/** Deals styles round a lobby so every kind turns up before any repeats. */
export function dealStyles(n: number, seed: number): Style[] {
  const rand = rng(seed),
    out: Style[] = [];
  while (out.length < n) {
    const deck: Style[] = Object.values(STYLES);
    while (deck.length) out.push(deck.splice(Math.floor(rand() * deck.length), 1)[0]);
  }
  return out.slice(0, n);
}

/** How much of the way round somewhere is clear for 8 m, from 0 to 1. Only the map counts, so it is worked out once. */
const opens = new WeakMap<object, Map<string, number>>();
export function openness(w: World, at: V3) {
  let known = opens.get(w.arena);
  if (!known) opens.set(w.arena, (known = new Map()));
  const key = `${at.x},${at.y},${at.z}`;
  let n = known.get(key);
  if (n === undefined) {
    n = 0;
    for (let i = 0; i < 12; i++) {
      const a = (i / 6) * Math.PI;
      if (!raycast(w.arena.boxes, v3(at.x, at.y + 1.3, at.z), v3(Math.sin(a), 0, Math.cos(a)), 8))
        n += 1 / 12;
    }
    known.set(key, n);
  }
  return n;
}

/** Thin walls that can be shot out and are still standing. */
const plugsOf = (w: World) => w.arena.tiles?.filter((b, i) => b.plug && w.tiles![i]) ?? [];

type Mode = 'hunt' | 'fight' | 'hide' | 'heal' | 'loot';

/**
 * What it is trying while nobody is in sight, on a floor that holds. It sticks to this for a few seconds:
 * - `push` to where somebody was last seen or heard, `flank` there by a way they can't see, or `hold` a place they will
 *   have to come past
 * - `search` where they could be
 */
interface Play {
  kind: 'push' | 'flank' | 'hold' | 'search';
  goal: V3;
  /** What to watch once there. */
  look?: V3;
  foe: number;
  from: number;
  until: number;
}

/**
 * What a bot is up to on a floor that breaks:
 * - `guard` its own side and listen, `wait` where somebody is about to surface, or `pounce` on them through their roof
 * - `flank` under the wall by a wide route, come up `under` them, `rush` an open tunnel, or just `seek`
 * - `flee` to the middle once the edges are falling away
 */
interface Scheme {
  kind: 'guard' | 'wait' | 'pounce' | 'flank' | 'under' | 'rush' | 'seek' | 'flee';
  goal: V3;
  /** Where to go from there. */
  then?: V3;
  /** Where it thought they were. */
  about: V3;
  from: number;
  until: number;
  watch?: V3;
  /** Going by what it has learned of them, so noises off don't draw it away. */
  sure?: boolean;
  /** When the news it goes by is from. */
  news: number;
  /** When it last thought about lying in wait instead. */
  weighed?: number;
}

export class Bot {
  mode: Mode = 'hunt';
  private rand: () => number;
  private yaw = 0;
  private pitch = 0;
  private path: V3[] = [];
  private pathI = 0;
  private repath = 0;
  private goal: V3 | null = null;
  /** Somewhere there was no way to, such as lead with a wall built over it, and when to try again. */
  private noWay: { at: V3; until: number }[] = [];
  private seenFor = 0;
  private unseen = 9;
  private known: V3 | null = null;
  private strafeDir = 1;
  private strafeT = 0;
  private aimHead = false;
  private wob = [0, 0];
  private wobT = [0, 0];
  private wobTimer = 0;
  private think = 0;
  private lastHp = 100;
  private wallCd = 0;
  private wallIn = 0;
  private burst = 0;
  private rest = 0;
  private stuck = 0;
  private lastPos = v3();
  private life = 0;
  private lookT = 0;
  private lookedAt = -1;
  private inView = false;
  /** How quickly it takes in somebody in view, less at the edge of sight and far off. */
  private notice = 1;
  private sees = false;
  /** Seconds left of not knowing where a shot came from, then of looking for whoever fired. */
  private lost = 0;
  private wary = 0;
  private hint: V3 | null = null;
  private struckAt = -1;
  private heardT = 0;
  private flinch = 0;
  private clock = 0;
  private nav!: Nav | TileNav;
  /** On a floor that breaks. */
  private tiles: TileNav | null = null;
  /** Shooting the floor out from under them, not at them. */
  private under = false;
  /** The block in its way, which it is shooting out. */
  private cut: V3 | null = null;
  private cutting = false;
  /** What it means to do on a floor that breaks. It sticks to this until it is done or overtaken by events. */
  private scheme: Scheme | null = null;
  private lastKind: Scheme['kind'] = 'seek';
  /** The best it has to go on: where somebody was last seen or heard. */
  private word: { pos: V3; at: number } | null = null;
  /** The last news it passed on or was passed. */
  private called: typeof this.word = null;
  private wordOf: V3 | null = null;
  /** Where everybody was when this life began: at their starts, where a round is one life. */
  private starts: V3[] = [];
  private heardDig = 0;
  private waiting = false;
  /** Seconds left of looking through a gap it has just opened. */
  private peek = 0;
  private pathFor: V3 | null = null;
  private stop = -1;
  /** Which point its side has given it in domination. */
  private claim = -1;
  private roam: V3 | null = null;
  private scanT = 0;
  /** Who it is after. */
  target = -1;
  /** Getting somewhere matters more than the fight: it shoots on the way, but doesn't stop. */
  private run = false;
  /** The sheltered spot a flag carrier is going to heal in, and when to look for another. */
  private nook: V3 | null = null;
  private nookAt = 0;
  private intel!: Side;
  play: Play | null = null;
  private lastPlay: Play['kind'] = 'search';
  /** Seconds each enemy has been in view for, besides the one it is after. */
  private glimpsed: number[] = [];
  private earT = 0;
  /** It looks the place over every other time it listens. */
  private heed = false;
  /** Better ground to fight from, close by, and when to look for it again. */
  private perch: V3 | null = null;
  private perchT = 0;
  private plan: WeaponId = 'smg';
  private unstick = 0;
  private caught = 0;
  private side = 1;
  private clickT = 0;
  private jabT = 0;
  /** Time left until a blow it has decided on, and how near it wants them first, rightly or not. */
  private windup: number | null = null;
  private armsLength = MELEE.reach * 0.85;
  private duck = 0;
  private slideHold = 0;
  private slideT = 0;
  private charge = 0;
  /** How readily it shoots its way through a passage. */
  sneaks = 1;
  /** Recent target offsets from now, so aim follows where the target was, as a person's would. */
  private trail: V3[] = [];
  /** The alloys it goes for, the one it means to master first. */
  taste: Alloy[];
  private shopT = 0;

  constructor(
    readonly id: number,
    readonly skill: Skill,
    seed = 7,
    /** Every bot in the match, so they don't all pile onto one player. */
    private pool: (Bot | null)[] = [],
    readonly style: Style = PLAIN,
  ) {
    this.rand = rng(seed);
    this.scanT = id * 0.03;
    this.lookT = (id % 4) / 120;
    // Numbers of its own, so a match without alloys goes as it always did.
    const pick = rng(seed * 31 + 7),
      deck = [...style.alloys];
    this.taste = [];
    while (deck.length) this.taste.push(deck.splice(Math.floor(pick() * deck.length), 1)[0]);
  }

  /** What to buy next, when it can be had: a start in two alloys, then all of the first, then what is left. */
  private shop(w: World, me: Player) {
    const [a, b, c] = this.taste;
    for (const [q, n] of [
      [a, 1],
      [b, 1],
      [a, 2],
      [a, 3],
      [b, 2],
      [c, 2],
    ] as const)
      if (q && w.tier(me, q) < n) {
        const { no } = w.offer(me.id, q);
        if (!no) return ALLOYS.indexOf(q) + 1;
        // Worth saving up for, unless it can never be had: whoever sat here before may have mastered another.
        if (no === 'ore') return 0;
      }
    return 0;
  }
  /** Buys between lives, or in a fight's quiet moments. Caught at it, it drops that and shoots. */
  private trade(w: World, me: Player, inp: Input, dt: number, d = 0) {
    if (!w.alloys) return;
    if (me.smelt) {
      if (this.sees && d < 30) inp.alloy = me.smelt;
      return;
    }
    if ((this.shopT -= dt) > 0) return;
    const quiet =
      this.unseen > 2.5 && this.wary <= 0 && !this.run && !me.forge && !this.cutting && this.mode !== 'heal';
    if (!w.instant(me) && !quiet) return;
    this.shopT = 0.6 + this.rand();
    inp.alloy = this.shop(w, me);
  }

  update(w: World, dt: number): Input {
    const inp = emptyInput(),
      me = w.players[this.id];
    this.intel = sideFor(w, me.team);
    this.intel.mourn(me.id);
    this.intel.bury();
    if (!me.alive) {
      this.trade(w, me, inp, dt);
      return inp;
    }
    this.intel.notice(me);
    this.tiles = isDeep(w.arena) ? tileNavFor(w) : null;
    this.nav = this.tiles ?? navFor(w.arena);
    if (this.tiles) habitsFor(w).watch();
    this.waiting = false;
    this.cutting = !!this.cut;
    this.cut = null;
    if (this.life !== me.life) this.reset(w, me);
    const foe = this.chooseFoe(w, me, dt);
    this.trail.push(copy(foe.pos));
    const late = this.skill.lag * (1 - 0.4 * this.keen(me));
    while (this.trail.length > 1 + Math.round(late / dt)) this.trail.shift();

    let looked = false;
    // Looking costs more than all the rest, and 30 times a second is plenty: nobody reacts faster.
    if ((this.lookT -= dt) <= 0 || this.lookedAt !== foe.id) {
      const eye = eyeOf(me);
      this.lookT = 1 / 30;
      looked = true;
      this.lookedAt = foe.id;
      this.inView =
        foe.alive &&
        this.makesOut(w, me, foe) &&
        this.faces(me, foe, this.sees ? 0.35 : 0) &&
        (this.los(w, eye, headOf(foe)) || this.los(w, eye, chestOf(foe)));
      const side = Math.min(1, this.offside(me, foe) / this.skill.view);
      this.notice =
        this.style.watch *
        (1 - 0.55 * side * side) *
        // Glass is there to be seen, but takes some spotting.
        Math.max(0.15, w.glimpse(me, foe)) *
        (1 - 0.15 * clamp((dist(me.pos, foe.pos) - 14) / 25, 0, 1));
    }
    const inView = this.inView && foe.alive,
      { reaction } = this.skill,
      settle = this.settle(me);
    this.clock += dt;
    this.flinch = Math.max(0, this.flinch - dt * 2);
    this.seenFor = inView
      ? Math.min(reaction + settle, this.seenFor + dt * (this.seenFor < reaction ? this.notice : 1))
      : Math.max(0, this.seenFor - dt * 2);
    // Nothing it does may depend on someone in view before it has had the time to notice them.
    const sees = inView && this.seenFor > reaction;
    if (sees && !this.sees) this.found(me, foe);
    this.sees = sees;
    this.unseen = sees ? 0 : this.unseen + dt;
    this.sense(w, me, foe, sees, dt);
    if (this.tiles) this.listen(w, me);
    else if ((this.earT -= dt) <= 0) {
      this.earT = 0.25;
      this.hark(w, me);
      if ((this.heed = !this.heed)) this.intel.look(me, this.yaw, this.skill.view);
    }
    // Sight, sound, and what the others on its side have called out. Never where you are without any of these.
    if (sees) {
      this.known = copy(foe.pos);
      if (looked) this.intel.saw(me, foe);
    } else if (!this.tiles && this.unseen > 0.8 && this.wary <= 0 && this.think <= 0) {
      const n = this.intel.about(me.id, foe.id, 5);
      this.known = n && !n.stale ? copy(n.pos) : this.unseen > 5 ? null : this.known;
    }

    if (this.known && this.known !== this.wordOf) this.word = { pos: (this.wordOf = this.known), at: w.time };

    this.think -= dt;
    this.wallCd -= dt;
    const hurt = me.hp < this.lastHp - 5;
    if (this.think <= 0 || hurt) {
      this.think = 0.3;
      this.decide(w, me, foe, sees);
    }

    const d = dist(me.pos, foe.pos);
    this.trade(w, me, inp, dt, d);
    if (w.phase === 'countdown') {
      if (!me.forge && !me.owned.has(this.plan) && w.phaseT < 2.6 && me.lead >= WEAPONS[this.plan].forge)
        inp.select = this.plan;
    } else if (w.phase === 'live') {
      this.pickWeapon(me, d, sees, inp);
      // Cover is a considered move for a losing fight, not a reflex to the first hit.
      if (hurt && sees && me.hp < this.style.wallAt && this.wallCd <= 0 && me.lead > 30 + w.wallCost(me)) {
        this.wallCd = this.style.wallRest * (w.tier(me, 'mason') ? 0.6 : 1);
        this.wallIn = this.rand() < this.skill.walls * this.style.walls ? 0.45 + this.rand() * 0.4 : 0;
      }
      if (this.wallIn > 0 && (this.wallIn -= dt) <= 0) inp.wall = sees;
      if (this.mode === 'fight' && sees) this.fight(w, me, foe, d, inp, dt);
      else if (this.mode === 'heal') {
        inp.heal = true;
        if ((me.hp > 92 && !this.plating(w, me)) || me.lead < 1) this.think = 0;
      } else this.travel(w, me, inp, dt);
      // Dig up spent lead when it's quiet.
      if (
        !sees &&
        this.unseen > 1 &&
        this.wary <= 0 &&
        this.mode !== 'heal' &&
        !this.cutting &&
        me.lead < 120 &&
        w.slugs.length &&
        w.canDig(me)
      )
        inp.dig = true;
      this.tricks(w, me, foe, sees, hurt, inp, dt);
    }
    this.lastHp = me.hp;
    if (this.tiles) this.mind(this.tiles, me, inp);
    this.aim(w, me, foe, sees, d, inp, dt);
    return inp;
  }

  /** Never walks off into the melt: whatever else it wanted, it stops at the edge. */
  private mind(t: TileNav, me: Player, inp: Input) {
    if (!me.grounded) return;
    const x = Math.cos(this.yaw) * inp.mx - Math.sin(this.yaw) * inp.mz,
      z = -Math.sin(this.yaw) * inp.mx - Math.cos(this.yaw) * inp.mz,
      far = inp.jump ? 2.2 : 0.45,
      to = (k: number) =>
        t.deadly(
          me.pos.x + x * far * k + me.vel.x * 0.12,
          me.pos.z + z * far * k + me.vel.z * 0.12,
          me.pos.y,
        );
    if (!to(1) && !to(0.5)) return;
    inp.mx = inp.mz = 0;
    inp.jump = inp.sprint = inp.crouch = false;
  }
  /** Whether the floor under them is the better target: always tempting when it is all that is left. */
  private dig(w: World, me: Player, foe: Player) {
    const t = this.tiles;
    if (!t || !foe.grounded || t.same(me.pos, foe.pos)) return false;
    const keen = (t.depth(foe.pos) <= 1 ? 1 : 0.5) * (0.6 + 0.4 * this.skill.tech);
    return this.rand() < keen && this.los(w, eyeOf(me), v3(foe.pos.x, foe.pos.y + 0.1, foe.pos.z));
  }

  /** Underground, sharp bots make good use of how close everyone is, and of how few ways there are to be shot from. */
  private keen(me: Player) {
    return this.tiles?.deep(me.pos) ? this.skill.tech : 0;
  }
  private settle(me: Player) {
    return this.skill.settle * (1 - 0.5 * this.keen(me));
  }
  /** How far round from where it is looking somebody is. */
  private offside(me: Player, q: Player) {
    return Math.abs(wrapAngle(anglesOf(sub(q.pos, me.pos)).yaw - this.yaw));
  }
  private faces(me: Player, q: Player, more = 0) {
    return (
      dist(me.pos, q.pos) < TOUCH ||
      this.offside(me, q) < this.skill.view * Math.sqrt(this.style.watch) + more
    );
  }
  /** Swinging round onto somebody carries the aim past them, or stops it short. */
  private found(me: Player, foe: Player) {
    const off = Math.min(1.6, this.offside(me, foe));
    this.wob[0] += (this.rand() - 0.5) * off * this.skill.guess * 1.4;
    this.wob[1] += (this.rand() - 0.5) * off * this.skill.guess * 0.5;
    this.wary = this.lost = 0;
  }
  /** Being hit, and hearing shots: it only learns roughly where from, and not at once. */
  private sense(w: World, me: Player, foe: Player, sees: boolean, dt: number) {
    const quick = 1 - 0.5 * this.keen(me),
      { reaction } = this.skill,
      guess = this.skill.guess * quick,
      lost = this.skill.lost * quick,
      hit = w.struck[me.id];
    this.wary -= dt;
    this.heardT -= dt;
    if (hit && hit.at !== this.struckAt) {
      const fresh = hit.at - this.struckAt > 0.05;
      this.struckAt = hit.at;
      if (fresh) this.flinch = Math.min(1, this.flinch + 0.35);
      if (!sees) {
        // Each further hit narrows it down.
        const again = this.wary > 0,
          a = Math.atan2(-hit.dir.x, -hit.dir.z) + (this.rand() - 0.5) * 2 * guess * (again ? 0.5 : 1),
          far = clamp(dist(me.pos, w.players[hit.by].pos) * (0.6 + this.rand() * 0.7), 3, 30);
        if (fresh) this.hint = v3(me.pos.x + Math.sin(a) * far, me.pos.y, me.pos.z + Math.cos(a) * far);
        if (!again) {
          this.lost = lost * (0.7 + this.rand() * 0.6);
          this.strafeDir = this.rand() < 0.5 ? 1 : -1;
        }
        this.wary = WARY + Math.max(0, this.lost);
      }
    } else if (!sees && this.wary <= 0 && this.heardT <= 0 && foe.alive && foe.sinceShot < 0.1) {
      const d = dist(me.pos, foe.pos);
      if (d < 30) {
        const r = (this.rand() - 0.5) * d * guess,
          s = (this.rand() - 0.5) * d * guess;
        this.heardT = 0.8;
        this.hint = v3(foe.pos.x + r, foe.pos.y, foe.pos.z + s);
        this.lost = reaction;
        this.wary = reaction + 1;
      }
    }
    if (!this.hint) return;
    if (sees) this.hint = null;
    else if ((this.lost -= dt) <= 0) {
      this.known = this.hint;
      this.hint = null;
      this.think = 0;
    }
  }

  /** Ducking under return fire and sliding. The timing is the same for everyone; how often comes with skill. */
  private tricks(w: World, me: Player, foe: Player, sees: boolean, hurt: boolean, inp: Input, dt: number) {
    const { tech } = this.skill,
      { crouch, slide } = this.style;
    this.duck -= dt;
    this.slideHold -= dt;
    this.slideT -= dt;
    const fighting = this.mode === 'fight' && sees;
    if (!fighting) this.duck = Math.min(this.duck, 0);
    // Duck when hit, or as a burst starts. Never where a low wall would then block the shot.
    else if (this.duck < -0.5 && me.grounded && (hurt || inp.fire || me.sinceShot < 0.1)) {
      const low = v3(me.pos.x, me.pos.y + 0.86, me.pos.z);
      this.duck =
        this.rand() < tech * crouch * (hurt ? 1 : 0.6) && this.los(w, low, chestOf(foe))
          ? 0.3 + this.rand() * 0.45
          : 0;
    }
    const speed = Math.hypot(me.vel.x, me.vel.z);
    if (this.slideT <= 0 && me.sprinting && me.grounded && speed > MOVE.run + 0.6 && me.slideCd <= 0) {
      const to = v3(me.pos.x + (me.vel.x / speed) * 4, me.pos.y, me.pos.z + (me.vel.z / speed) * 4);
      // Worth most on the way into a fight or away from one.
      const keen = this.mode === 'hide' || sees ? 1 : 0.4;
      if (this.nav.walkable(me.pos, to, w.walls)) {
        if (this.rand() < tech * slide * keen) this.slideHold = 0.4 + this.rand() * 0.25;
        this.slideT = 0.8 + this.rand();
      }
    }
    inp.crouch = this.duck > 0 || this.slideHold > 0;
  }

  /** The enemy worth fighting now: in view first, then near, avoiding ones others are already on. */
  private chooseFoe(w: World, me: Player, dt: number): Player {
    const now = w.players[this.target];
    if ((this.scanT -= dt) > 0 && now?.alive) return now;
    this.scanT = 0.2;
    const eye = eyeOf(me);
    const alone = w.solo || w.players.length === w.teams,
      { wits } = this.skill,
      top = w.rules === 'ffa' ? Math.max(...w.kills) : Infinity;
    let best = now ?? w.enemies(me)[0],
      low = Infinity;
    for (const q of w.enemies(me)) {
      if (!q.alive) continue;
      const crowd = this.pool.filter(
        b => b && b !== this && b.target === q.id && w.players[b.id].alive,
      ).length;
      const seen =
        this.makesOut(w, me, q) &&
        this.faces(me, q) &&
        (this.los(w, eye, headOf(q)) || this.los(w, eye, chestOf(q)));
      // It takes in the rest of them too, no quicker than it would the one it is after.
      this.glimpsed[q.id] = seen ? (this.glimpsed[q.id] ?? 0) + 0.2 : 0;
      if (seen && q.id !== this.target && this.glimpsed[q.id] > this.skill.reaction) this.intel.saw(me, q);
      const news = this.intel.about(me.id, q.id),
        // Two on one is how a side wins fights. On your own, leave them to each other.
        shared = alone ? crowd * 7 : crowd === 1 ? -5 * wits : crowd * 7,
        cost =
          (seen || this.tiles
            ? dist(me.pos, q.pos)
            : news
              ? dist(me.pos, news.pos) + (w.time - news.at) * 2 + (news.stale ? 15 : 0)
              : 45) +
          shared -
          (seen ? 30 + (100 - q.hp) * 0.1 * wits : 0) -
          // Somebody new takes as long to react to as the first did, so a fight once started is seen through.
          (q.id === this.target ? (seen && !this.tiles ? 16 : 6) : 0) -
          // Whoever has your flag comes before the rest.
          (w.flags[me.team]?.by === q.id ? 34 : 0) -
          // And so does whoever is about to win.
          (w.kills[q.id] === top && top >= w.target - 3 ? 8 * wits : 0);
      if (cost < low) {
        low = cost;
        best = q;
      }
    }
    if (best.id !== this.target) {
      // A new face takes as long to react to as the first one did.
      this.target = best.id;
      this.trail = [];
      this.seenFor = 0;
      this.unseen = 1;
      this.sees = false;
      if (this.wary <= 0) this.known = null;
    }
    return best;
  }

  private reset(w: World, me: Player) {
    this.life = me.life;
    // What hit it in its last life is no news in this one.
    this.struckAt = w.struck[me.id]?.at ?? -1;
    this.nook = null;
    this.nookAt = 0;
    this.play = this.perch = null;
    this.claim = -1;
    this.starts = w.players.map(p => copy(p.pos));
    // A whole lobby starts at once. Spread out, so they don't all work out their way in the same step.
    this.think = (this.id % 10) * 0.03;
    this.glimpsed = [];
    this.target = -1;
    this.run = false;
    this.roam = null;
    this.yaw = me.yaw;
    this.pitch = 0;
    this.path = [];
    this.goal = null;
    this.noWay = [];
    this.known = null;
    this.trail = [];
    this.scheme = this.word = this.wordOf = this.pathFor = null;
    this.waiting = false;
    this.heardDig = 0;
    this.seenFor = 0;
    this.sees = false;
    this.hint = null;
    this.lost = this.wary = this.heardT = this.flinch = 0;
    this.unseen = 9;
    this.lastHp = 100;
    this.wallIn = 0;
    this.mode = 'hunt';
    this.duck = this.slideHold = this.charge = 0;
    this.windup = null;
    this.plan = this.style.guns[Math.floor(this.rand() * this.style.guns.length)];
    if (!this.tiles && this.rand() < this.skill.wits * 0.6) this.plan = this.answer(w, me) ?? this.plan;
    // Underground nearly every fight starts within arm's reach. The better its aim, the less it needs one for that.
    if (this.tiles && this.rand() < 0.85 * (1 - this.skill.tech)) this.plan = 'shotgun';
  }

  /** Near enough to make out. Whoever has a flag is shown to everyone, at any distance. */
  private makesOut(w: World, me: Player, q: Player) {
    return w.carried(q.id) >= 0 || w.reaches(me, q);
  }
  private los(w: World, a: V3, b: V3) {
    const d = dist(a, b);
    // Nobody is hidden by a wall they can shoot through.
    const boxes =
      w.tier(this.id, 'mason') >= 3
        ? w.boxes.filter(q => !w.walls.some(k => k.owner === this.id && k.id === q.wallId))
        : w.boxes;
    return !raycast(boxes, a, norm(sub(b, a)), d);
  }
  /** Whether somebody else there could hit this place. Walls it can shoot through itself still keep them out. */
  private bare(w: World, from: V3, at: V3) {
    return !raycast(w.boxes, from, norm(sub(at, from)), dist(from, at));
  }
  /** On the last of its lives, which is worth more care than the ones before. */
  private lastLife(w: World) {
    return w.livesLeft[this.id] === 0;
  }

  /** Where it has to stand for its side to score, if anywhere. A quiet point of their own needs nobody on it. */
  private duty(w: World, me: Player): V3 | null {
    if (w.zone) return w.zoneAt();
    const q = w.posts[this.claim];
    return q && (q.team !== me.team || q.by >= 0 || q.contested) ? q.at : null;
  }

  /** Somewhere on the point around here. */
  private spot(c: V3) {
    for (let i = 0; i < 12; i++) {
      const a = this.rand() * Math.PI * 2,
        r = ZONE.radius * (0.15 + 0.7 * this.rand()),
        id = this.nav.nearestNode(v3(c.x + Math.cos(a) * r, c.y, c.z + Math.sin(a) * r));
      if (id < 0) continue;
      const n = this.nav.nodes[id];
      if (Math.hypot(n.x - c.x, n.z - c.z) < ZONE.radius * 0.9) return v3(n.x, n.y, n.z);
    }
    return copy(c);
  }

  /** What its side wants of it. */
  private order(w: World): Order | null {
    return squadFor(w, w.players[this.id].team).orderFor(this.member);
  }
  private get member(): Member {
    return { id: this.id, wits: this.skill.wits, patient: this.style.patient };
  }

  /** Where the flags want it, and whether that comes before whatever fight it is in. */
  private errand(w: World, me: Player, order: Order | null): { at: V3; run: boolean } {
    const own = w.flags[me.team],
      to = (p: V3) => dist(me.pos, p);
    /** Somewhere else near this place each time it gets there. */
    const about = (c: V3, r: number) => {
      if (!this.roam || to(this.roam) < 1.2 || dist(this.roam, c) > r + 3) {
        this.roam = copy(c);
        for (let i = 0; i < 12; i++) {
          const a = this.rand() * Math.PI * 2,
            far = r * (0.4 + 0.6 * this.rand()),
            n =
              this.nav.nodes[this.nav.nearestNode(v3(c.x + Math.cos(a) * far, c.y, c.z + Math.sin(a) * far))];
          if (!n || dist(n, c) > r + 2 || to(n) < 1.5) continue;
          this.roam = v3(n.x, n.y, n.z);
          break;
        }
      }
      return this.roam;
    };
    const lies = own.away && own.by < 0;
    if (w.carried(me.id) >= 0) {
      if (!own.away) return { at: own.home, run: true };
      // Nothing counts until your own is back: fetch it if it is close, or stay near the stand.
      return lies && to(own.pos) < 14
        ? { at: own.pos, run: true }
        : { at: about(own.home, 7), run: to(own.home) > 14 };
    }
    if (lies && to(own.pos) < 9) return { at: own.pos, run: true };
    switch (order?.job) {
      case 'fetch':
        return { at: own.pos, run: true };
      case 'chase': {
        const thief = w.players[own.by];
        if (!thief) break;
        // Everybody sees who has a flag and knows where they take it, so go where they will be.
        const at =
          to(own.pos) < 10 || this.skill.wits < 0.3
            ? own.pos
            : headOff(me.pos, own.pos, w.flags[thief.team].home);
        return { at: this.stand(at), run: false };
      }
      case 'escort': {
        const mate = w.players[w.flags[order.flag!]?.by];
        if (!mate?.alive) break;
        return { at: about(mate.pos, 5), run: false };
      }
      case 'take': {
        const f = w.flags[order.flag!];
        return { at: f.pos, run: f.by < 0 && to(f.pos) < 9 };
      }
      case 'guard': {
        const n = this.known;
        if (n && dist(n, own.home) < 15) return { at: n, run: false };
        // On the move: whoever stands still at a stand is the first to go down.
        break;
      }
    }
    return { at: about(own.home, 8), run: false };
  }
  /** The nearest place to one that can be stood on. */
  private stand(at: V3): V3 {
    const n = this.nav.nodes[this.nav.nearestNode(at)];
    return n ? v3(n.x, n.y, n.z) : copy(at);
  }

  /** Hit in the last few seconds, and not only hearing shots. */
  private stung(w: World) {
    return this.struckAt >= 0 && w.time - this.struckAt < WARY;
  }

  /** Somewhere near with walls most of the way round, and little out of the way to `home`. */
  private shelter(w: World, me: Player, home: V3): V3 | null {
    let best: V3 | null = null,
      low = Infinity;
    for (let i = 0; i < 40; i++) {
      const id = this.nav.nearestNode(
        v3(me.pos.x + (this.rand() - 0.5) * 24, me.pos.y, me.pos.z + (this.rand() - 0.5) * 24),
      );
      if (id < 0) continue;
      const n = this.nav.nodes[id],
        far = dist(n, me.pos),
        cost = far + dist(n, home);
      if (far > 13 || cost >= low || Math.abs(n.y - me.pos.y) > 1) continue;
      if (this.noWay.some(q => q.until > w.time && dist(q.at, n) < 1)) continue;
      if (openness(w, n) > 0.4) continue;
      const k = this.known;
      if (k && this.bare(w, v3(k.x, k.y + 1.62, k.z), v3(n.x, n.y + 1.3, n.z))) continue;
      low = cost;
      best = v3(n.x, n.y, n.z);
    }
    return best;
  }

  /** A hurt flag carrier heals only out of the way, and otherwise keeps going. True once that is settled. */
  private nurse(w: World, me: Player, job: { at: V3; run: boolean }, sees: boolean) {
    const resting = !!this.nook && this.mode === 'heal',
      calm = !sees && this.unseen > 0.8 && !this.stung(w),
      close = job.run && dist(me.pos, job.at) < NEARLY;
    if (!calm || me.lead < (resting ? 1 : 15) || me.hp >= (this.nook ? 70 : 40) || (close && !resting)) {
      this.nook = null;
      return false;
    }
    if (this.nook && this.noWay.some(q => q.until > w.time && dist(q.at, this.nook!) < 1)) this.nook = null;
    if (!this.nook && w.time >= this.nookAt) {
      this.nookAt = w.time + 1;
      this.nook = this.shelter(w, me, job.at);
    }
    if (!this.nook) return false;
    this.run = true;
    this.goal = this.nook;
    this.mode = dist(me.pos, this.nook) < 0.8 ? 'heal' : 'hide';
    return true;
  }

  private decide(w: World, me: Player, foe: Player, sees: boolean) {
    const order = this.tiles ? null : this.order(w),
      // Against several at once it backs off sooner.
      low =
        me.hp <
        this.style.heal +
          (this.lastLife(w) ? 15 * this.skill.wits : 0) +
          (sees && !this.tiles && this.odds(w, me, foe.pos, foe.hp) < 0.3 ? 20 * this.skill.wits : 0),
      canHeal = me.lead >= 15,
      job = w.flags.length ? this.errand(w, me, order) : null,
      carries = !!job && w.carried(me.id) >= 0;
    if (w.posts.length && order) this.claim = w.posts.findIndex(q => q.at === order.at);
    if (carries && this.nurse(w, me, job!, sees)) return;
    this.run =
      !!job?.run &&
      (carries || !(canHeal && !sees && this.unseen > 0.8 && me.hp < (this.mode === 'heal' ? 70 : 40)));
    if (this.run) {
      this.mode = 'hunt';
      this.goal = job!.at;
      return;
    }
    if (low && canHeal && !sees && this.wary > 0 && this.lost <= 0 && this.known) {
      // Nothing between here and there to be shot through: this is as good a place as any.
      if (this.tiles && !this.bare(w, v3(this.known.x, this.known.y + 1.62, this.known.z), chestOf(me))) {
        this.mode = 'heal';
        return;
      }
      // Hit by someone it can't find: away first, heal after.
      if (this.mode !== 'hide' || !this.goal) this.goal = this.cover(w, me, this.known);
      this.mode = this.goal ? 'hide' : 'hunt';
      if (!this.goal) this.goal = this.known;
      return;
    }
    if (low && canHeal && !sees && this.unseen > 0.5 && !carries) {
      this.mode = 'heal';
      return;
    }
    if (this.mode === 'heal' && !sees && canHeal && !carries && (me.hp < 90 || this.plating(w, me))) return;
    if (!sees && this.unseen > 2 && this.wary <= 0 && me.lead > 70 && !carries && this.plating(w, me)) {
      this.mode = 'heal';
      return;
    }
    if (low && canHeal && sees && foe.hp > me.hp * 0.8) {
      if (this.mode !== 'hide' || !this.goal || dist(this.goal, me.pos) < 1)
        this.goal = this.cover(w, me, foe.pos);
      this.mode = this.goal ? 'hide' : 'fight';
      return;
    }
    if (sees) {
      this.mode = 'fight';
      return;
    }
    this.noWay = this.noWay.filter(n => n.until > w.time);
    const piles = w.pickups.filter(
      p =>
        p.rest &&
        !this.noWay.some(n => dist(n.at, p.pos) < 1) &&
        // Never back out of a tunnel for what is lying up top.
        (!this.tiles || (Math.abs(p.pos.y - me.pos.y) < 1 && dist(p.pos, me.pos) < 6)),
    );
    const saving = this.style.sniper && !me.owned.has('sniper');
    if (
      me.lead < (this.tiles ? 25 : w.zone || w.posts.length || job ? 40 : saving ? 130 : 70) &&
      piles.length
    ) {
      piles.sort((a, b) => dist(a.pos, me.pos) - dist(b.pos, me.pos));
      this.mode = 'loot';
      this.goal = piles[0].pos;
      return;
    }
    this.mode = 'hunt';
    if (this.tiles) this.burrow(w, me, foe, this.tiles);
    else this.goal = this.plot(w, me, foe, order, job).goal;
  }

  // ---------------------------------------------------------------- planning, on a floor that holds

  /** Shots across the map and running feet nearby, whoever they are from. How far off a guess is grows with distance. */
  private hark(w: World, me: Player) {
    for (const q of w.enemies(me)) {
      if (!q.alive || (q.id === this.target && this.sees)) continue;
      const d = dist(me.pos, q.pos),
        loud =
          q.sinceShot < 0.25
            ? 48
            : !q.grounded || q.crouching
              ? 0
              : w.quiet(q)
                ? 0
                : (q.sprinting ? 16 : Math.hypot(q.vel.x, q.vel.z) > 4 ? 9 : 0) * w.noise(q);
      if (d > loud) continue;
      const off = () => (this.rand() - 0.5) * d * this.skill.guess * 0.7;
      this.intel.heard(me, q, this.stand(v3(q.pos.x + off(), q.pos.y, q.pos.z + off())));
    }
  }
  /** What to forge against the people it is up against, once it has seen enough of how they fight. */
  private answer(w: World, me: Player): WeaponId | null {
    const met = w
      .enemies(me)
      .map(q => this.intel.studies[q.id])
      .filter(s => s.sure > 0.2);
    if (!met.length) return null;
    const range = met.reduce((n, s) => n + s.range, 0) / met.length;
    return range < 6.5 ? 'shotgun' : range > 11 ? 'smg' : null;
  }
  /** How a fight with somebody there would go, 0 to 1, by health, lead, guns and who else is around. */
  private odds(w: World, me: Player, at: V3, hp: number) {
    const armed = me.lead > 20 && me.owned.size > 1 ? 0.1 : -0.1;
    let n = 0.5 + (me.hp - hp) / 200 + armed;
    for (const p of w.players)
      if (p.team === me.team && p.id !== me.id && p.alive && dist(p.pos, me.pos) < 14) n += 0.15;
    this.intel.news.forEach((q, id) => {
      if (
        q &&
        id !== this.target &&
        !q.stale &&
        w.time - q.at < 4 &&
        w.players[id].alive &&
        dist(q.pos, at) < 12
      )
        n -= 0.15;
    });
    return clamp(n, 0, 1);
  }

  /** Where to go with nobody in sight: what its side wants first, then whatever gives it the best of the next fight. */
  private plot(w: World, me: Player, foe: Player, order: Order | null, job: { at: V3 } | null): Play {
    const now = w.time,
      last = this.intel.about(me.id, foe.id, 8),
      news = last && !last.stale ? last : null,
      make = (kind: Play['kind'], goal: V3, seconds: number, look?: V3): Play =>
        (this.play = { kind, goal, look, foe: foe.id, from: now, until: now + seconds });
    if (job) return make(order?.job === 'take' && this.skill.wits > 0.3 ? 'flank' : 'push', job.at, 1);
    if (w.zone) {
      const at = w.zoneAt(),
        next = +(order?.job === 'ahead'),
        had = this.play;
      if (this.stop !== w.zone.i + next || !this.roam || dist(this.roam, me.pos) < 1.2) {
        this.stop = w.zone.i + next;
        this.roam = this.spot(w.zoneAt(next));
      } else if (had?.kind === 'push' && now < had.until) return had;
      // The point decides where to be. Someone close by is still worth turning on, for a moment at a time.
      const near =
        !next && this.known && dist(this.known, at) < ZONE.radius + 5 && w.inZone(me, ZONE.radius + 3);
      return make('push', near && this.rand() < 0.5 ? copy(this.known!) : this.roam, 1.2);
    }
    if (w.posts.length) {
      const i = Math.max(0, this.claim),
        { at } = w.posts[i],
        had = this.play;
      if (this.stop !== i || !this.roam || dist(this.roam, me.pos) < 1.2) {
        this.stop = i;
        this.roam = this.spot(at);
      } else if (had?.kind === 'push' && now < had.until) return had;
      const near = this.known && dist(this.known, at) < ZONE.radius + 5 && w.within(me, at, ZONE.radius + 3);
      return make('push', near && this.rand() < 0.5 ? copy(this.known!) : this.roam, 1.2);
    }
    const p = this.play;
    if (p && now < p.until && p.foe === foe.id) {
      // Word of them somewhere else bends the plan, or ends the wait.
      if (!news || news.at <= p.from) {
        if (p.kind === 'search' || news) return p;
      } else if (p.kind === 'hold') {
        if (dist(news.pos, p.look!) < 9) return p;
      } else if (p.kind !== 'search') {
        if (dist(news.pos, p.goal) > 2.5) p.goal = copy(news.pos);
        return p;
      }
    }
    if (p) this.lastPlay = p.kind;
    if (!news) {
      const way = this.passage(w);
      if (way) return make('search', way, 12);
      const others = this.pool.flatMap(b =>
          b && b !== this && b.play?.kind === 'search' && w.players[b.id].team === me.team
            ? [b.play.goal]
            : [],
        ),
        to = this.intel.search(me, foe.id, others, this.rand, this.skill.wits);
      return make('search', to ?? copy(w.arena.centre), 14);
    }
    if (order?.job === 'anchor') return make('hold', order.at, 5, order.look);
    return this.choose(w, me, news, order, make);
  }
  /** Scores each way of going after somebody who is out of sight, and takes the best. */
  private choose(
    w: World,
    me: Player,
    news: News,
    order: Order | null,
    make: (kind: Play['kind'], goal: V3, seconds: number, look?: V3) => Play,
  ): Play {
    const { wits } = this.skill,
      { patient } = this.style,
      study = this.intel.studies[this.target],
      // Before it has seen much of them, it takes them for anybody.
      chases = 0.5 + (study.chases - 0.5) * study.sure * wits,
      odds = this.odds(w, me, news.pos, news.hp),
      far = dist(me.pos, news.pos),
      again = (k: Play['kind']) => (this.lastPlay === k ? 0.55 : 1),
      luck = () => 1 + (this.rand() - 0.5) * (0.7 - 0.4 * wits),
      care = this.lastLife(w) ? 0.25 * wits : 0,
      score = {
        // Worth it with the upper hand, or against somebody who is hurt and would only heal.
        push: (0.35 + 0.65 * odds) * (1.15 - 0.45 * patient) * (1.2 - 0.4 * chases) * (1 - care) * luck(),
        // Against somebody who comes after people, let them.
        hold:
          wits *
          (0.45 + 0.55 * (1 - odds)) *
          (0.6 + 0.7 * patient) *
          (0.55 + 0.9 * chases) *
          (1 + care) *
          again('hold') *
          luck(),
        // Takes time, so not for somebody close or about to come round the corner.
        flank:
          wits *
          (order?.job === 'flank' ? 1.6 : 0.85) *
          clamp((far - 5) / 8, 0, 1) *
          (1.25 - 0.6 * chases) *
          again('flank') *
          luck(),
      };
    if (score.hold > score.push && score.hold > score.flank) {
      const at = this.stake(w, me, news.pos);
      if (at) return make('hold', at.goal, 2.5 + 3 * patient + 1.5 * this.rand(), at.look);
    }
    return make(score.flank > score.push ? 'flank' : 'push', copy(news.pos), 6);
  }
  /** Close by, a place that covers where somebody will come from, with little of itself on show. */
  private stake(w: World, me: Player, from: V3): { goal: V3; look: V3 } | null {
    const way = navFor(w.arena).findPath(from, me.pos, w.walls),
      ground = groundFor(w.arena);
    if (way.length < 6) return null;
    const near = ground.near(me.pos, 8);
    let best: { goal: V3; look: V3 } | null = null,
      top = 0;
    const want = Math.min(this.reach(me), w.sight(me) * 0.8);
    for (let i = 0; i < 10 && near.length; i++) {
      const p = near.splice(Math.floor(this.rand() * near.length), 1)[0],
        eye = v3(p.x, p.y + 1.5, p.z);
      if (Math.abs(p.y - me.pos.y) > 2.5 || dist(p, from) < 4) continue;
      // The first of their way here that shows from it.
      let mouth: V3 | null = null;
      for (let k = 2; k < way.length && !mouth; k += 4)
        if (this.los(w, eye, v3(way[k].x, way[k].y + 1.1, way[k].z))) mouth = way[k];
      if (!mouth) continue;
      const gap = dist(mouth, p),
        score =
          1 -
          Math.abs(gap - want) / 14 -
          ground.bare(p) * 0.7 -
          dist(p, me.pos) / 20 +
          Math.max(0, p.y - mouth.y) * 0.15 +
          (this.bare(w, v3(mouth.x, mouth.y + 1.5, mouth.z), v3(p.x, p.y + 0.6, p.z)) ? 0 : 0.3) -
          // By night, lead lights up whoever is beside it.
          (w.dark > 0.3 && w.arena.scrap.some(s => dist(s, p) < 4) ? 0.4 : 0);
      if (gap > 2.5 && score > top) {
        top = score;
        best = { goal: v3(p.x, p.y, p.z), look: v3(mouth.x, mouth.y + 1, mouth.z) };
      }
    }
    return best;
  }
  /**
   * What places cost on top of the metres. Each bot leans its own way, so a side doesn't walk in a line. Going round
   * somebody, or with a flag, it also keeps out of view of whoever it knows of and away from where others fell.
   */
  private toll(w: World, sly: boolean) {
    const me = w.players[this.id],
      lean = 0.3 * this.skill.wits,
      salt = (this.id * 7919 + me.life * 104729) | 0,
      lane = (at: V3) => {
        const h = Math.imul(
          (Math.floor(at.x / 6) * 73856093) ^ (Math.floor(at.z / 6) * 19349663) ^ salt,
          2654435761,
        );
        return (((h >>> 8) & 255) / 255) * lean;
      };
    if (!sly) return lane;
    const ground = groundFor(w.arena),
      memo = new Map<number, number>(),
      threats = this.intel.news.flatMap((n, id) => {
        const at = n && !n.stale && w.time - n.at < 7 && w.players[id].alive ? ground.closest(n.pos) : null;
        return at ? [at] : [];
      });
    return (at: V3) => {
      const key =
        (Math.floor(at.x / 1.5) + 200) * 4096 + (Math.floor(at.z / 1.5) + 200) * 4 + (at.y > 1 ? 1 : 0);
      let n = memo.get(key);
      if (n !== undefined) return n;
      n = lane(at) + Math.min(1, this.intel.grim(at)) * 0.5;
      for (const t of threats) {
        const d = dist(at, t);
        if (d < 32 && d > 3 && ground.shows(t, at)) n += 1.6 * (1 - d / 40);
      }
      memo.set(key, n);
      return n;
    };
  }
  /**
   * Better ground within a few steps to fight this one from. It has to have them in view; cover from them for the legs,
   * cover from anybody else, the right range, height, and room from friends all count.
   */
  private better(w: World, me: Player, foe: Player): V3 | null {
    const ground = groundFor(w.arena),
      duty = this.duty(w, me),
      near = ground.near(me.pos, 6),
      want = Math.min(this.reach(me), w.sight(me) * 0.8),
      foeEye = eyeOf(foe),
      rest = this.intel.news
        .filter((n, id) => n && id !== foe.id && !n.stale && w.time - n.at < 3 && w.players[id].alive)
        .slice(0, 2)
        .map(n => v3(n!.pos.x, n!.pos.y + 1.5, n!.pos.z)),
      mates = w.players.filter(p => p.team === me.team && p.id !== me.id && p.alive),
      rate = (p: V3) => {
        const eye = v3(p.x, p.y + 1.55, p.z);
        if (!this.los(w, eye, chestOf(foe))) return -1;
        let n = 0.5 * (1 - dist(p, me.pos) / 6) - Math.abs(dist(p, foe.pos) - want) / 12;
        if (!this.bare(w, foeEye, v3(p.x, p.y + 0.6, p.z))) n += 0.5;
        for (const t of rest) if (!this.bare(w, t, v3(p.x, p.y + 1.2, p.z))) n += 0.4;
        n += clamp(p.y - foe.pos.y, -1, 2) * 0.15;
        if (mates.some(q => dist(q.pos, p) < 2.5)) n -= 0.4;
        if (duty && Math.hypot(p.x - duty.x, p.z - duty.z) > ZONE.radius * 0.9) n -= 2;
        return n;
      };
    let best: Perch | null = null,
      // Where it is has to be clearly worse, or it would never stop moving about.
      top = rate(me.pos) + 0.25;
    for (let i = 0; i < 8 && near.length; i++) {
      const p = near.splice(Math.floor(this.rand() * near.length), 1)[0];
      if (!this.nav.walkable(me.pos, p, w.walls)) continue;
      const n = rate(p);
      if (n > top) {
        top = n;
        best = p;
      }
    }
    return best && v3(best.x, best.y, best.z);
  }

  /** Now and then, a walled-off way through: between two of its thin walls. */
  private passage(w: World) {
    const ends = w.arena.tiles?.filter(b => b.plug) ?? [];
    if (ends.length < 2 || this.rand() > 0.3 * this.skill.tech * this.sneaks) return null;
    const mid = (k: 'x' | 'z') => ends.reduce((n, b) => n + b.min[k] + b.max[k], 0) / ends.length / 2;
    return v3(mid('x'), ends[0].min.y, mid('z'));
  }

  /** Digging carries through the ground: near enough, it gives away where somebody is. */
  private listen(w: World, me: Player) {
    if (this.sees) return;
    for (const d of w.digs) {
      if (d.at <= this.heardDig || w.time - d.at < this.skill.reaction || w.players[d.by].team === me.team)
        continue;
      const far = dist(d.pos, me.pos);
      this.heardDig = d.at;
      if (far > 20) continue;
      const off = () => (this.rand() - 0.5) * (1 + far * this.skill.guess * 0.5);
      this.word = { pos: v3(d.pos.x + off(), d.pos.y, d.pos.z + off()), at: w.time };
    }
  }

  /** Bots on its side that are still in the round. */
  private mates(w: World): Bot[] {
    const { team } = w.players[this.id];
    return this.pool.filter(
      (b): b is Bot => !!b && b !== this && w.players[b.id].team === team && w.players[b.id].alive,
    );
  }
  /** Lets its side know where somebody is, unless they have fresher news. */
  private call(w: World) {
    const { word } = this;
    if (!word || word === this.called) return;
    this.called = word;
    for (const b of this.mates(w)) if (!b.word || word.at - b.word.at > 2) b.word = b.called = { ...word };
  }

  /** Picks a way to get at somebody through the ground, then keeps to it. */
  private burrow(w: World, me: Player, foe: Player, t: TileNav) {
    this.call(w);
    const now = w.time,
      s = this.scheme,
      word = this.word && now - this.word.at < 9 ? this.word : null,
      out = (p: V3) => Math.max(Math.abs(p.x), Math.abs(p.z));
    if (w.crumbling && out(me.pos) > w.arena.half * 0.4) {
      // The edges go first. Nothing else matters as much as being in the middle.
      if (s?.kind !== 'flee') {
        const safe = t.standing().filter(n => out(n) < w.arena.half * 0.35 && Math.abs(n.y - me.pos.y) < 5);
        safe.sort((a, b) => dist(a, me.pos) - dist(b, me.pos));
        const to = safe[Math.floor(this.rand() * Math.min(6, safe.length))];
        if (to)
          this.scheme = {
            kind: 'flee',
            goal: v3(to.x, to.y, to.z),
            about: me.pos,
            news: now,
            from: now,
            until: now + 20,
          };
      }
      if (this.scheme) this.goal = this.scheme.goal;
      return;
    }
    if (s && s.kind !== 'flee' && now < s.until && this.keep(w, me, t, s, word)) {
      if (this.scheme) this.goal = this.scheme.goal;
      return;
    }
    if (s) this.lastKind = s.kind;
    this.scheme = this.devise(w, me, foe, t, word?.pos ?? null);
    this.goal = this.scheme.goal;
  }
  /** Carries on with a plan, bent to fit what it has heard since. False if it no longer makes sense. */
  private keep(w: World, me: Player, t: TileNav, s: Scheme, word: typeof this.word) {
    const now = w.time;
    if (!word || word.at <= s.news || now - s.news < 1.2) return true;
    const near = dist(word.pos, me.pos);
    // Just what a guard is listening for.
    if (s.kind === 'guard') return !!s.sure && near >= 5;
    const off = dist(word.pos, s.about);
    if (s.kind === 'wait' || s.kind === 'pounce') return off < 5;
    // Digging close by is worth stopping for.
    if (now - (s.weighed ?? -9) > 4 && near < 9 && s.kind !== 'rush') {
      s.weighed = now;
      const trap = this.ambush(w, me, t, word.pos);
      if (trap) {
        this.lastKind = s.kind;
        this.scheme = trap;
        return true;
      }
    }
    s.news = word.at;
    if (off < 2.5) return true;
    s.about = word.pos;
    // They have moved on. The same plan still gets there, and the tunnel so far isn't wasted.
    if (s.then) s.then = t.toward(word.pos);
    else if (s.kind === 'under') {
      const to = this.beside(t, word.pos, me.pos, word.pos.y - TILE.tall);
      if (!to) return false;
      s.goal = to;
    } else s.goal = t.toward(word.pos);
    s.until = Math.max(s.until, now + 6);
    return true;
  }
  private draft(
    w: World,
    kind: Scheme['kind'],
    goal: V3,
    about: V3,
    seconds: number,
    more: Partial<Scheme> = {},
  ): Scheme {
    return { kind, goal, about, news: w.time, from: w.time, until: w.time + seconds, ...more };
  }
  /** A way to let somebody heard close by come to it, or to get them where they are, if this is the moment. */
  private ambush(w: World, me: Player, t: TileNav, about: V3): Scheme | null {
    const { tech } = this.skill,
      up = !t.deep(me.pos),
      deep = t.deep(about),
      near = Math.hypot(about.x - me.pos.x, about.z - me.pos.z),
      make = (kind: Scheme['kind'], goal: V3, seconds: number, more: Partial<Scheme> = {}) =>
        this.draft(w, kind, goal, about, seconds, more);
    if (deep && up && near < 9 && this.rand() < 0.35 + 0.3 * tech) {
      // Right underneath: take the roof off them and shoot down the hole.
      const edge = this.beside(t, about, me.pos, me.pos.y);
      if (edge && !t.digs(t.findPath(me.pos, edge, w.walls))) return make('pounce', edge, 7);
    }
    // They are on their way through the ground: be looking at the place they come out.
    if (
      near < (up ? 18 : 9) &&
      this.rand() < (deep ? 0.55 : 0.1) * (0.6 + tech) * (this.lastKind === 'wait' ? 0.4 : 1)
    ) {
      const spot = this.lurk(w, me, t, about);
      if (spot) return make('wait', spot.at, 5 + this.rand() * 4, { watch: spot.mouth });
      // In a shaft of its own there is nowhere to go: stop, face them, and let them break through.
      const here = near < 7 ? t.spot(me.pos) : null;
      if (here)
        return make('wait', here, 4 + this.rand() * 2, { watch: v3(about.x, about.y + 1.2, about.z) });
    }
    return null;
  }
  private devise(w: World, me: Player, foe: Player, t: TileNav, heard: V3 | null): Scheme {
    const now = w.time,
      { tech } = this.skill,
      last = this.lastKind,
      about =
        // With nothing fresh to go on: the last it heard, or else the end they started from.
        heard ?? this.word?.pos ?? this.starts[foe.id] ?? copy(w.arena.centre),
      make = (kind: Scheme['kind'], goal: V3, seconds: number, more: Partial<Scheme> = {}) =>
        this.draft(w, kind, goal, about, seconds, more),
      r = this.rand(),
      up = !t.deep(me.pos),
      habits = habitsFor(w),
      habit = habits.of[foe.id],
      theirWay = habits.crossing(foe.id),
      // How far it goes by what it has seen of them: more with every round, and better bots make more of it.
      sure = Math.min(1, habit.rounds / 2) * (0.35 + 0.65 * tech);
    // A team goes in, or waits, as one: whoever makes up their mind first is followed.
    const lead = heard
      ? null
      : this.mates(w).find(b => b.scheme && now - b.scheme.from < 4 && dist(b.scheme.about, me.pos) > 4)
          ?.scheme;
    if (lead?.kind === 'flank' && lead.then)
      return make('flank', lead.goal, lead.until - now, { then: lead.then, about: lead.about });
    if (lead?.kind === 'guard' && up) {
      const post = this.post(w, me, t);
      if (post)
        return make('guard', post.at, lead.until - now, { watch: lead.sure ? lead.watch : post.watch });
    }
    if (lead) return make('seek', t.toward(lead.about), lead.until - now, { about: lead.about });
    // Worth it against somebody who always comes, a waste of time against somebody who never does.
    const hold = (this.style.sniper ? 0.6 : 0.4) + (0.5 - habit.waits + 0.4 * habit.steady) * sure;
    if (!heard && up && last !== 'guard' && r < hold) {
      const exit = this.rand() < sure * habit.steady ? this.exit(w, me, t, theirWay) : null;
      if (exit) return make('guard', exit.at, 14 + this.rand() * 8, { watch: exit.mouth, sure: true });
      // Let them come: a spot with a view of its own ground, and its ears open.
      const post = this.post(w, me, t);
      if (post) return make('guard', post.at, 7 + this.rand() * 8, { watch: post.watch });
    }
    const path = t.findPath(me.pos, about, w.walls),
      digs = t.digs(path),
      near = Math.hypot(about.x - me.pos.x, about.z - me.pos.z);
    // An open way to them: take it.
    if (heard && path.length && !digs) return make('rush', t.toward(about), 10);
    const trap = heard && this.ambush(w, me, t, about);
    if (trap) return trap;
    // Up beside them from below, and the block they stand on goes.
    if (heard && last !== 'under' && this.rand() < 0.25 + 0.3 * tech) {
      const under = this.beside(t, about, me.pos, about.y - TILE.tall);
      if (under) return make('under', under, 12 + digs * 1.5);
    }
    // Under the wall well to one side, then up where they aren't looking.
    if (last !== 'flank' && this.rand() < 0.75) {
      const dx = about.x - me.pos.x,
        dz = about.z - me.pos.z,
        l = Math.hypot(dx, dz) || 1,
        // The other way from where they come through, so as not to meet them head on.
        theirs = theirWay
          ? Math.sign(
              (theirWay.z - (about.z + me.pos.z) / 2) * dx - (theirWay.x - (about.x + me.pos.x) / 2) * dz,
            )
          : 0,
        side = theirs && this.rand() < sure * habit.steady ? -theirs : this.rand() < 0.5 ? 1 : -1;
      for (const k of [side, -side]) {
        const wide = k * (4 + this.rand() * 4),
          low = t.spot(
            v3(
              (about.x + me.pos.x) / 2 - (dz / l) * wide,
              about.y - TILE.tall * (this.rand() < 0.8 ? 3 : 4),
              (about.z + me.pos.z) / 2 + (dx / l) * wide,
            ),
          ),
          to = t.nearestNode(
            v3(about.x + (dx / l) * 3 - (dz / l) * k * 4, about.y, about.z + (dz / l) * 3 + (dx / l) * k * 4),
          );
        if (low && to >= 0 && near > 7) return make('flank', low, 30, { then: { ...t.nodes[to] } });
      }
    }
    return make('seek', t.toward(about), 12 + digs * 1.5);
  }
  /** A spot covering the ground where somebody has been coming up on this side of the wall. */
  private exit(w: World, me: Player, t: TileNav, way: V3 | null) {
    if (!way) return null;
    const dx = me.pos.x - way.x,
      dz = me.pos.z - way.z,
      // Straight away from the wall, whichever way it runs: the longer way home is along it.
      out = t.underWall(v3(way.x + TILE.size, 0, way.z)) ? v3(0, 0, Math.sign(dz)) : v3(Math.sign(dx), 0, 0),
      mouth = v3(way.x + out.x * TILE.size * 2, me.pos.y, way.z + out.z * TILE.size * 2);
    return this.covering(w, me, t, mouth);
  }
  /** The nearest place next to somebody, at a given height. */
  private beside(t: TileNav, about: V3, from: V3, y: number): V3 | null {
    return (
      [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]
        .map(([x, z]) => t.spot(v3(about.x + x * TILE.size, y, about.z + z * TILE.size)))
        .filter(p => p !== null)
        .sort((a, b) => dist(a, from) - dist(b, from))[0] ?? null
    );
  }
  /** Somewhere on its own side that sees plenty of ground, with something at its back. */
  private post(w: World, me: Player, t: TileNav): { at: V3; watch: V3 } | null {
    const all = t.standing().filter(n => Math.abs(n.y - me.pos.y) < 0.3 && dist(n, me.pos) < 16),
      any = () => all[Math.floor(this.rand() * all.length)],
      marks = Array.from({ length: 12 }, any).filter(q => q);
    let best: { at: V3; watch: V3 } | null = null,
      top = 0;
    for (let i = 0; i < 16 && marks.length; i++) {
      const q = any(),
        eye = v3(q.x, q.y + 1.5, q.z),
        seen = marks.filter(m => dist(m, q) > 2 && this.los(w, eye, v3(m.x, m.y + 0.8, m.z))),
        score = seen.length + (4 * Math.max(Math.abs(q.x), Math.abs(q.z))) / w.arena.half;
      if (score <= top || !seen.length || t.digs(t.findPath(me.pos, q, w.walls))) continue;
      const mid = seen.reduce((n, m) => add(n, m), v3());
      top = score;
      best = { at: v3(q.x, q.y, q.z), watch: v3(mid.x / seen.length, q.y + 1, mid.z / seen.length) };
    }
    return best;
  }
  /** Somewhere it can walk to now, a few metres from where they will come out, with a clear view of it. */
  private lurk(w: World, me: Player, t: TileNav, about: V3): { at: V3; mouth: V3 } | null {
    // Back along their shortest way here, as far as it is already open: that is where they break through.
    const way = t.findPath(about, me.pos, w.walls);
    let i = way.length - 1;
    while (i > 0 && !t.blocking(way[i - 1], way[i])) i--;
    if (i < 1) return null;
    return this.covering(w, me, t, way[i]);
  }
  /** Somewhere it can walk to now with a clear view of a place, a few metres off. */
  private covering(w: World, me: Player, t: TileNav, mouth: V3): { at: V3; mouth: V3 } | null {
    for (let n = 0; n < 14; n++) {
      const a = this.rand() * Math.PI * 2,
        far = 3.5 + this.rand() * 4,
        to = t.spot(v3(mouth.x + Math.sin(a) * far, me.pos.y, mouth.z + Math.cos(a) * far));
      if (!to || !this.los(w, v3(to.x, to.y + 1.5, to.z), v3(mouth.x, mouth.y + 1, mouth.z))) continue;
      const path = t.findPath(me.pos, to, w.walls);
      if (path.length && !t.digs(path)) return { at: to, mouth };
    }
    return null;
  }
  /** In place. Waits, strikes, or is done with this plan. */
  private arrived(me: Player, t: TileNav, inp: Input) {
    const s = this.scheme;
    if (!s || s.goal !== this.goal || Math.abs(s.goal.y - me.pos.y) > 0.6) return false;
    if (Math.hypot(s.goal.x - me.pos.x, s.goal.z - me.pos.z) > 0.5) return false;
    if (s.kind === 'wait' || s.kind === 'guard') {
      this.waiting = true;
      inp.crouch = s.kind === 'wait' && this.skill.tech > 0.3;
      return true;
    }
    if (s.then) {
      this.goal = s.goal = s.then;
      s.then = undefined;
      return false;
    }
    if (s.kind === 'under') this.cut = t.blocking(me.pos, v3(s.about.x, me.pos.y, s.about.z));
    if (s.kind === 'pounce') this.cut = t.below(s.about, me.pos.y);
    if (this.cut) return true;
    // Nobody here: what it knew is used up.
    if (s.kind !== 'flank') this.word = null;
    this.lastKind = s.kind;
    this.scheme = null;
    this.think = 0;
    return true;
  }

  private cover(w: World, me: Player, foe: V3): V3 | null {
    const found: { at: V3; score: number }[] = [],
      eye = v3(foe.x, foe.y + 1.62, foe.z);
    for (let i = 0; i < 60; i++) {
      const id = this.nav.nearestNode(
        v3(me.pos.x + (this.rand() - 0.5) * 24, me.pos.y, me.pos.z + (this.rand() - 0.5) * 24),
      );
      if (id < 0) continue;
      const n = this.nav.nodes[id];
      const d = dist(n, me.pos);
      if (d > 13 || d < 1.5 || Math.abs(n.y - me.pos.y) > 1) continue;
      if (this.bare(w, eye, v3(n.x, n.y + 1.3, n.z))) continue;
      found.push({ at: v3(n.x, n.y, n.z), score: d - dist(n, foe) * 0.4 });
    }
    found.sort((a, b) => a.score - b.score);
    const { tiles } = this;
    if (!tiles) return found[0]?.at ?? null;
    // Digging with somebody shooting at your back is no way out.
    return found.slice(0, 5).find(q => !tiles.digs(tiles.findPath(me.pos, q.at, w.walls)))?.at ?? null;
  }

  /** Whether there is a shield to put on, and the lead to spare for it. */
  private plating(w: World, me: Player) {
    return me.shield < w.shieldOf(me) - 1 && me.lead > 45;
  }

  private pickWeapon(me: Player, d: number, sees: boolean, inp: Input) {
    if (me.forge || me.smelt) return;
    if (!sees && this.unseen > 0.8 && me.owned.size < 2 && me.lead >= WEAPONS[this.plan].forge + 15) {
      inp.select = this.plan;
      return;
    }
    if (this.style.sniper && !sees && this.unseen > 0.8 && !me.owned.has('sniper')) {
      if (me.lead >= WEAPONS.sniper.forge + 10) {
        inp.select = 'sniper';
        return;
      }
    }
    const can = (w: WeaponId) => me.owned.has(w) && (me.stoke > 0 || me.lead >= WEAPONS[w].perShot * 2);
    if (this.cutting && !sees) {
      // A block gives back about what it takes to shoot it out.
      const tool: WeaponId =
        me.lead < 50 ? 'pistol' : can('shotgun') ? 'shotgun' : can('smg') ? 'smg' : 'pistol';
      if (tool !== me.weapon && me.cooldown <= 0) inp.select = tool;
      return;
    }
    const want: WeaponId =
      can('sniper') && d > 13
        ? 'sniper'
        : can('shotgun') && (d < 9 || !can('smg')) && d < 16
          ? 'shotgun'
          : can('smg') && d < 30
            ? 'smg'
            : 'pistol';
    if (want !== me.weapon && me.cooldown <= 0) inp.select = want;
  }

  private fight(w: World, me: Player, foe: Player, d: number, inp: Input, dt: number) {
    if ((this.strafeT -= dt) <= 0) {
      this.strafeT = this.skill.strafe * this.style.strafe * (0.5 + this.rand());
      this.strafeDir = this.rand() < 0.8 ? -this.strafeDir : this.strafeDir;
      this.aimHead = this.rand() < this.skill.head;
      this.under = this.dig(w, me, foe);
      if (this.rand() < this.style.jump) inp.jump = true;
      // Across open ground a charge only gets you shot.
      if (d > this.reach(me) + 4 && d < CHARGE && this.rand() < this.style.charge * (0.4 + this.skill.tech))
        this.charge = 0.9;
    }
    const ideal = this.reach(me),
      duty = this.duty(w, me);
    this.charge = d > ideal + 1 ? this.charge - dt : 0;
    if (!this.tiles && (this.perchT -= dt) <= 0) {
      this.perchT = 0.9 + this.rand() * 0.6;
      // Making for the point, getting there is what counts.
      this.perch =
        (!duty || w.within(me, duty)) && this.rand() < this.skill.wits ? this.better(w, me, foe) : null;
    }
    if (this.perch && dist(this.perch, me.pos) < 0.6) this.perch = null;
    const to = norm(v3(foe.pos.x - me.pos.x, 0, foe.pos.z - me.pos.z));
    const fwd = clamp((d - ideal) / 4, -0.7, 1);
    let mx = to.x * fwd - to.z * this.strafeDir * 0.9,
      mz = to.z * fwd + to.x * this.strafeDir * 0.9;
    if (this.perch && this.charge <= 0) {
      const way = norm(v3(this.perch.x - me.pos.x, 0, this.perch.z - me.pos.z));
      mx = way.x + mx * 0.35;
      mz = way.z + mz * 0.35;
    }
    // Fight from the point, or on the way to it.
    if (duty && !w.within(me, duty, ZONE.radius * 0.75)) {
      const x = duty.x - me.pos.x,
        z = duty.z - me.pos.z,
        l = Math.hypot(x, z) || 1,
        pull = w.within(me, duty) ? 0.7 : 1;
      mx = mx * (1 - pull * 0.6) + (x / l) * pull;
      mz = mz * (1 - pull * 0.6) + (z / l) * pull;
    }
    // Turn around rather than strafing into a wall or off a ledge.
    if (this.tiles) {
      // With holes all round, it only moves where there is ground, and would rather stand and shoot than go round.
      const open = (x: number, z: number) =>
        // A tunnel leaves half a step either way, and that is enough to be harder to hit.
        this.nav.walkable(me.pos, v3(me.pos.x + x * 0.4, me.pos.y, me.pos.z + z * 0.4), w.walls);
      if (!open(mx, mz)) {
        this.strafeDir *= -1;
        [mx, mz] = open(to.x * fwd, to.z * fwd)
          ? [to.x * fwd, to.z * fwd]
          : open(-to.z * this.strafeDir, to.x * this.strafeDir)
            ? [-to.z * this.strafeDir, to.x * this.strafeDir]
            : [0, 0];
      }
    } else if (!this.nav.walkable(me.pos, v3(me.pos.x + mx, me.pos.y, me.pos.z + mz), w.walls)) {
      this.strafeDir *= -1;
      mx = to.x * fwd;
      mz = to.z * fwd;
      if (fwd > 0.3 && !this.nav.walkable(me.pos, v3(me.pos.x + mx, me.pos.y, me.pos.z + mz), w.walls)) {
        this.goal = copy(foe.pos);
        this.travel(w, me, inp, dt);
        return;
      }
    }
    if (this.charge > 0 && this.nav.walkable(me.pos, foe.pos, w.walls)) {
      mx = to.x - to.z * this.strafeDir * 0.25;
      mz = to.z + to.x * this.strafeDir * 0.25;
      inp.sprint = true;
    }
    this.steer(inp, mx, mz);
  }

  /** Metres it wants between itself and who it is fighting. */
  private reach(me: Player) {
    return me.weapon === 'shotgun' ? this.skill.close * this.style.crowd : this.style.range;
  }

  private travel(w: World, me: Player, inp: Input, dt: number) {
    if (!this.goal) return;
    if (this.tiles) {
      if (this.arrived(me, this.tiles, inp)) return;
      if (this.pathFor !== this.goal) this.repath = 0;
    } else if (this.mode === 'hunt' && this.posted(me, inp)) return;
    const sly = !this.tiles && this.mode === 'hunt' && (this.play?.kind === 'flank' || w.carried(me.id) >= 0);
    // Where it is going has changed: the way there as it was is no use.
    if (sly && this.pathFor && dist(this.pathFor, this.goal) > 3) this.repath = Math.min(this.repath, 0);
    this.repath -= dt;
    if (this.repath <= 0 && me.grounded) {
      // Half a tunnel is worth nothing, so it isn't forever looking for a better one.
      this.repath = (this.tiles ? 3 : sly ? 1.5 : 0.5) + this.rand() * 0.3;
      this.pathFor = this.goal;
      this.path = this.tiles
        ? this.tiles.findPath(me.pos, this.goal, w.walls)
        : navFor(w.arena).findPath(me.pos, this.goal, w.walls, plugsOf(w), this.toll(w, sly));
      this.pathI = 0;
      if (!this.path.length && dist(this.goal, me.pos) > 1) {
        // Waiting here for a way to open could take all match.
        this.noWay.push({ at: copy(this.goal), until: w.time + 12 });
        this.known = this.roam = this.scheme = this.word = this.play = null;
        this.think = 0;
      }
    }
    if (this.pathI >= this.path.length) return;
    // Aim for the furthest point we can walk to directly: this is what makes the route look natural.
    let next = this.path[this.pathI];
    for (let i = this.pathI; i < Math.min(this.path.length, this.pathI + (sly ? 6 : 24)); i++) {
      if (me.grounded && this.nav.walkable(me.pos, this.path[i], w.walls)) {
        next = this.path[i];
        this.pathI = i;
      } else if (i > this.pathI + 4) break;
    }
    const dx = next.x - me.pos.x,
      dz = next.z - me.pos.z;
    let h = Math.hypot(dx, dz);
    if (this.carve(me, next, inp) || this.breach(w, me, next)) return;
    // Through, and somebody is close: a look first, rather than straight into their aim. In a team it would hold up
    // whoever is behind.
    if (
      this.cutting &&
      this.near(w, me, 7) &&
      !this.mates(w).length &&
      this.rand() < 0.4 + 0.6 * this.skill.tech
    )
      this.peek = 0.35 + 0.4 * this.rand();
    if ((this.peek -= dt) > 0) return;
    // Dropped somewhere else, or the way has gone.
    if (this.tiles && me.grounded && (h > TILE.size * 1.7 || next.y - me.pos.y > TILE.tall + 0.5))
      if (!this.nav.walkable(me.pos, next, w.walls)) this.repath = Math.min(this.repath, 0.1);
    if (h < 0.3 && this.pathI < this.path.length - 1) {
      this.pathI++;
      next = this.path[this.pathI];
      if (this.carve(me, next, inp)) return;
      if (this.tiles) h = Math.hypot(next.x - me.pos.x, next.z - me.pos.z);
    }
    const mx = next.x - me.pos.x,
      mz = next.z - me.pos.z,
      l = Math.hypot(mx, mz) || 1;
    if (h < 0.3 && this.pathI >= this.path.length - 1) {
      // The floor there may have changed since: this is where the way ended.
      if (this.tiles && this.scheme?.goal === this.goal) {
        // Still on the way down.
        if (!me.grounded) return;
        if (Math.abs(next.y - me.pos.y) > 0.6) {
          this.repath = 0;
          return;
        }
        this.goal = this.scheme.goal = this.pathFor = copy(me.pos);
        return;
      }
      this.think = 0;
      if (this.mode === 'hunt') {
        // Nobody here after all.
        if (
          !this.tiles &&
          this.play &&
          (this.play.kind === 'push' || this.play.kind === 'flank') &&
          dist(this.play.goal, me.pos) < 3
        )
          this.intel.left(this.play.foe);
        this.known = this.play = null;
      }
      // As near as it can get, and the lead is still lying there.
      if (this.mode === 'loot') this.noWay.push({ at: copy(this.goal), until: w.time + 12 });
      return;
    }
    if (next.y - me.pos.y > 0.46 && l < 1.8) inp.jump = me.grounded;
    this.steer(inp, mx / l, mz / l);
    inp.sprint = true;

    // Caught on a corner: a hop first, then a step to one side, then to the other.
    if ((this.stuck += dt) > 0.45) {
      if (Math.hypot(me.pos.x - this.lastPos.x, me.pos.z - this.lastPos.z) < 0.35 && !me.mantle) {
        if (++this.caught > 1) {
          this.unstick = 0.25;
          this.side = -this.side;
        }
        inp.jump = me.grounded;
        this.repath = 0;
      } else this.caught = 0;
      this.stuck = 0;
      this.lastPos = copy(me.pos);
    }
    if ((this.unstick -= dt) > 0) this.steer(inp, (-mz / l) * this.side, (mx / l) * this.side);
  }

  /** In the place it means to hold, watching. */
  private posted(me: Player, inp: Input) {
    const p = this.play;
    if (!p?.look || this.goal !== p.goal) return false;
    if (Math.hypot(p.goal.x - me.pos.x, p.goal.z - me.pos.z) > 0.6 || Math.abs(p.goal.y - me.pos.y) > 0.6)
      return false;
    this.waiting = true;
    inp.crouch = p.kind === 'hold' && this.skill.tech > 0.3;
    this.stuck = this.caught = 0;
    this.lastPos = copy(me.pos);
    return true;
  }

  /** Somebody heard close by a moment ago. */
  private near(w: World, me: Player, far: number) {
    const { word } = this;
    return word && w.time - word.at < 2.5 && dist(word.pos, me.pos) < far ? word.pos : null;
  }

  /** Stands in the middle of its own block and shoots out the one in the way. */
  private carve(me: Player, next: V3, inp: Input) {
    if (!this.tiles || !me.grounded) return false;
    this.cut = this.tiles.blocking(me.pos, next);
    // Meant to go down here, and since then what was below has gone.
    if (!this.cut && next.y < me.pos.y - 1 && this.tiles.same(me.pos, next)) this.repath = 0;
    if (!this.cut) return false;
    const mid = this.tiles.tile(me.pos),
      x = mid.x - me.pos.x,
      z = mid.z - me.pos.z;
    if (Math.hypot(x, z) > 0.15) this.steer(inp, clamp(x * 3, -1, 1), clamp(z * 3, -1, 1));
    this.stuck = this.caught = 0;
    this.lastPos = copy(me.pos);
    return true;
  }

  /** Shoots out a thin wall in its way, walking up to it meanwhile. True once it is right in front. */
  private breach(w: World, me: Player, next: V3) {
    const at = plugsOf(w).find(
      b => Math.hypot((b.min.x + b.max.x) / 2 - me.pos.x, (b.min.z + b.max.z) / 2 - me.pos.z) < 5,
    );
    if (!at) return false;
    const from = v3(me.pos.x, me.pos.y + 1.1, me.pos.z),
      way = v3(next.x - me.pos.x, 0, next.z - me.pos.z);
    if (Math.hypot(way.x, way.z) < 0.01) return false;
    const hit = raycast(w.boxes, from, norm(way), 4);
    if (!hit?.box.plug) return false;
    this.cut = add(from, norm(way), hit.t + 0.1);
    if (hit.t > 1.2) return false;
    this.stuck = this.caught = 0;
    this.lastPos = copy(me.pos);
    return true;
  }

  /** World direction to local strafe/forward. */
  private steer(inp: Input, x: number, z: number) {
    const fx = -Math.sin(this.yaw),
      fz = -Math.cos(this.yaw);
    inp.mz = x * fx + z * fz;
    inp.mx = x * Math.cos(this.yaw) - z * Math.sin(this.yaw);
  }

  private aim(w: World, me: Player, foe: Player, sees: boolean, d: number, inp: Input, dt: number) {
    const o = w.shotOrigin(me),
      k = this.skill;
    if ((this.wobTimer -= dt) <= 0) {
      this.wobTimer = 0.18 + this.rand() * 0.25;
      // First shots are wild and tighten up, so breaking line of sight always buys you something.
      const fresh = 1 + 1.6 * clamp(1 - (this.seenFor - k.reaction) / this.settle(me), 0, 1);
      // Through a scope people wait for the shot instead of spraying at it.
      const e =
        k.error *
        (1 - 0.4 * this.keen(me)) *
        (me.weapon === 'sniper' ? STEADY : 1) *
        fresh *
        (1 + this.flinch * k.guess) *
        (0.75 + Math.hypot(foe.vel.x, foe.vel.z) / 14);
      this.wobT = [(this.rand() - 0.5) * 2 * e, (this.rand() - 0.5) * 1.3 * e];
    }
    for (const i of [0, 1]) this.wob[i] += (this.wobT[i] - this.wob[i]) * Math.min(1, dt * 7);

    let yaw = this.yaw,
      pitch = 0,
      glance = false,
      about = false;
    // Running with a flag, only who is near and not behind is worth turning to.
    const way = this.path[Math.min(this.pathI + 2, this.path.length - 1)],
      ahead =
        !way || (way.x - me.pos.x) * (foe.pos.x - me.pos.x) + (way.z - me.pos.z) * (foe.pos.z - me.pos.z) > 0;
    const tracking = sees && !(this.run && (d > 18 || (!ahead && d > 5)));
    const // Shot at, it leaves the digging and turns to whoever it was.
      turned = this.wary > 0 && this.lost <= 0 && !!this.known,
      cut = !sees && !turned && !(this.inView && foe.alive) ? this.cut : null;
    if (tracking) {
      const floor = this.under && foe.grounded && this.tiles ? this.tiles.tile(foe.pos) : null,
        now = floor ?? (this.aimHead ? headOf(foe) : chestOf(foe));
      // A scope is held ahead of someone moving, so less of the delay shows.
      const late = this.trail[me.weapon === 'sniper' ? this.trail.length >> 1 : 0];
      // The floor doesn't dodge, so a shot at it is steadier and needs no catching up.
      const a = anglesOf(sub(floor ?? add(now, sub(late, foe.pos)), o)),
        k = floor ? 0.5 : 1;
      yaw = a.yaw + this.wob[0] * k;
      pitch = a.pitch + this.wob[1] * k;
    } else if (cut) {
      const a = anglesOf(sub(cut, o));
      // Straight down or up, any way round will do.
      if (Math.abs(a.pitch) < 1.1) yaw = a.yaw;
      pitch = a.pitch;
    } else {
      // Look where we're going, or at the last place the target was.
      const searching = ((this.wary > 0 && this.lost <= 0) || this.unseen < 1.5) && this.known,
        ahead = this.tiles
          ? this.waiting
            ? this.scheme?.watch
            : // Only as far as it can see: the next turn, not what is beyond the wall.
              this.path[Math.min(this.pathI + 1, this.path.length - 1)]
          : this.waiting
            ? this.play?.look
            : undefined,
        look =
          ahead && !(this.wary > 0 && this.lost <= 0)
            ? ahead
            : searching || (this.mode !== 'hunt' && this.known)
              ? this.known
              : (this.path[Math.min(this.pathI + 3, this.path.length - 1)] ?? this.known);
      if (look && Math.hypot(look.x - me.pos.x, look.z - me.pos.z) > 0.6)
        yaw = anglesOf(sub(look, me.pos)).yaw;
      // Nobody stares straight ahead: glance to the sides on the move, and sweep wider when something is out there.
      const sweep = !this.tiles
        ? this.waiting && this.play?.kind === 'hold'
          ? 0.3
          : 1
        : this.waiting
          ? this.scheme?.kind === 'guard' && !this.scheme.sure
            ? 1.2
            : 0.25
          : this.tiles.deep(me.pos)
            ? 0.2
            : 0.6;
      yaw += Math.sin(this.clock * (searching ? 3.4 : 1.5) + this.id) * (searching ? 0.75 : 0.5) * sweep;
      // Still working out where that came from: keep facing the way it was.
      if (this.lost > 0 && (this.tiles || this.stung(w))) yaw = this.yaw;
      // On its way somewhere, only whoever hit it or was just in view is worth running backwards for. Anything else it
      // looks round at, and runs on.
      const x = Math.cos(this.yaw) * inp.mx - Math.sin(this.yaw) * inp.mz,
        z = -Math.sin(this.yaw) * inp.mx - Math.cos(this.yaw) * inp.mz;
      if (
        !this.tiles &&
        Math.hypot(x, z) > 0.1 &&
        (this.run || !(this.stung(w) || this.unseen < 0.7 || this.mode === 'hide'))
      ) {
        const way = Math.atan2(-x, -z);
        yaw = way + clamp(wrapAngle(yaw - way), -ASIDE, ASIDE);
        // Back to where it is going, such as after a start: round first, then off.
        if (me.grounded && Math.abs(wrapAngle(this.yaw - way)) > 1.7) {
          inp.mx = inp.mz = 0;
          inp.jump = false;
          about = true;
        }
      }
      // Something moved at the edge of sight: the head comes round before it knows what it is looking at.
      if (this.inView && foe.alive) {
        yaw = this.seenFor > k.reaction * 0.35 ? anglesOf(sub(foe.pos, me.pos)).yaw + this.wob[0] : this.yaw;
        glance = true;
      }
    }
    const r = 1 - Math.exp(-(tracking || cut ? k.turn : about ? 12 : 6) * dt),
      most = k.swing * (glance ? 0.6 : 1) * dt;
    // Keep world-space movement intact while the view turns.
    const wx = Math.cos(this.yaw) * inp.mx - Math.sin(this.yaw) * inp.mz,
      wz = -Math.sin(this.yaw) * inp.mx - Math.cos(this.yaw) * inp.mz;
    this.yaw += clamp(wrapAngle(yaw - this.yaw) * r, -most, most);
    this.pitch += (pitch - this.pitch) * r;
    this.steer(inp, wx, wz);
    inp.yaw = this.yaw;
    inp.pitch = this.pitch;
    inp.aim = add(o, dirFrom(this.yaw, this.pitch), 40);

    if (!tracking || w.phase !== 'live' || inp.heal) this.windup = null;
    if (!(tracking || cut) || w.phase !== 'live' || inp.heal) return;
    // Near enough to touch, a blow finishes off the weak for nothing. Otherwise a loaded shotgun or SMG does more.
    const better =
      (me.weapon === 'shotgun' || me.weapon === 'smg') && me.cooldown <= 0.2 && me.lead >= w.shotCost(me);
    if (me.swung > 0) {
      this.windup = null;
      this.jabT = (1 - k.trigger) * 1.1 * this.rand();
      this.armsLength = MELEE.reach * (0.85 + k.gauge * (this.rand() * 2 - 1));
    } else if (this.windup !== null) {
      // Once decided it goes through with it, so whoever steps back in time is missed. Nobody hits out at someone long gone.
      if (d > MELEE.reach * 1.4) this.windup = null;
      else inp.melee = (this.windup -= dt) <= 0;
      return;
    } else if (
      tracking &&
      d < this.armsLength &&
      Math.abs(wrapAngle(anglesOf(sub(foe.pos, me.pos)).yaw - this.yaw)) < 0.7 &&
      (!better || foe.hp <= MELEE.damage) &&
      (this.jabT -= dt) <= 0
    ) {
      this.windup = k.jab * (0.6 + 0.8 * this.rand());
      return;
    }
    // Firing stops a sprint, so a charge holds its shots until the slide.
    if (this.charge > 0 && inp.sprint && !me.sliding) return;
    const off = Math.hypot(wrapAngle(yaw - this.yaw), pitch - this.pitch);
    this.burst -= dt;
    this.rest -= dt;
    this.clickT -= dt;
    if (cut) this.burst = 0.1;
    else if (this.burst <= 0 && this.rest <= 0) {
      this.burst = 0.35 + this.rand() * 0.6;
      this.rest = this.burst + (1 - k.trigger) * 1.2 * this.rand();
    }
    const range = me.weapon === 'shotgun' ? 13 : 60;
    const near = cut ? 0.2 : me.weapon === 'sniper' ? 0.01 + 0.2 / d : 0.09 + 0.3 / d;
    if (off < near && (cut || d < range) && this.burst > 0) {
      if (WEAPONS[me.weapon].auto) inp.fire = true;
      else if (this.clickT <= 0 && me.cooldown <= 0) {
        inp.fire = !me.triggerHeld;
        if (inp.fire) this.clickT = w.intervalOf(me) + (cut ? 0.05 : (1 - k.trigger) * 0.3);
      }
    }
    inp.ads = !cut && d > (me.weapon === 'sniper' ? 7 : 14) && me.weapon !== 'shotgun';
  }
}
