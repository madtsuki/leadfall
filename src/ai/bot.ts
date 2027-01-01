import { raycast } from '../sim/arena';
import { MOVE, WEAPONS, type WeaponId, ZONE } from '../sim/config';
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
import { type Nav, navFor } from './nav';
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
  },
  /** Casts cover early and often, and heals behind it. */
  builder: { ...PLAIN, range: 12, crouch: 0.7, slide: 0.3, walls: 3, wallAt: 80, wallRest: 6, heal: 60 },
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
  },
} satisfies Record<string, Style>;

/** How much of its usual wobble a bot has behind a sniper. */
const STEADY = 0.22;
/** Seconds it keeps looking round after a hit or a shot from out of sight. */
const WARY = 2.6;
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

type Mode = 'hunt' | 'fight' | 'hide' | 'heal' | 'loot';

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
  private nav!: Nav;
  private stop = -1;
  private roam: V3 | null = null;
  private scanT = 0;
  /** Who it is after. */
  target = -1;
  private plan: WeaponId = 'smg';
  private unstick = 0;
  private caught = 0;
  private side = 1;
  private clickT = 0;
  private duck = 0;
  private slideHold = 0;
  private slideT = 0;
  private charge = 0;
  /** Recent target offsets from now, so aim follows where the target was, as a person's would. */
  private trail: V3[] = [];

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
  }

  update(w: World, dt: number): Input {
    const inp = emptyInput(),
      me = w.players[this.id];
    if (!me.alive) return inp;
    this.nav = navFor(w.arena);
    if (this.life !== me.life) this.reset(me);
    const foe = this.chooseFoe(w, me, dt);
    this.trail.push(copy(foe.pos));
    if (this.trail.length > 1 + Math.round(this.skill.lag / dt)) this.trail.shift();

    // Looking costs more than all the rest, and 30 times a second is plenty: nobody reacts faster.
    if ((this.lookT -= dt) <= 0 || this.lookedAt !== foe.id) {
      const eye = eyeOf(me);
      this.lookT = 1 / 30;
      this.lookedAt = foe.id;
      this.inView =
        foe.alive &&
        this.faces(me, foe, this.sees ? 0.35 : 0) &&
        (this.los(w, eye, headOf(foe)) || this.los(w, eye, chestOf(foe)));
      const side = Math.min(1, this.offside(me, foe) / this.skill.view);
      this.notice =
        this.style.watch *
        (1 - 0.55 * side * side) *
        (1 - 0.15 * clamp((dist(me.pos, foe.pos) - 14) / 25, 0, 1));
    }
    const inView = this.inView && foe.alive,
      { reaction, settle } = this.skill;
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
    // Sight, gunfire, and after a while a rough hunch about where you are.
    if (sees) this.known = copy(foe.pos);
    else if (this.unseen > 5 && this.wary <= 0 && foe.alive && this.think <= 0) {
      this.known = v3(foe.pos.x + (this.rand() - 0.5) * 8, foe.pos.y, foe.pos.z + (this.rand() - 0.5) * 8);
    }

    this.think -= dt;
    this.wallCd -= dt;
    const hurt = me.hp < this.lastHp - 5;
    if (this.think <= 0 || hurt) {
      this.think = 0.3;
      this.decide(w, me, foe, sees);
    }

    const d = dist(me.pos, foe.pos);
    if (w.phase === 'countdown') {
      if (!me.forge && !me.owned.has(this.plan) && w.phaseT < 2.6 && me.lead >= WEAPONS[this.plan].forge)
        inp.select = this.plan;
    } else if (w.phase === 'live') {
      this.pickWeapon(me, d, sees, inp);
      // Cover is a considered move for a losing fight, not a reflex to the first hit.
      if (hurt && sees && me.hp < this.style.wallAt && this.wallCd <= 0 && me.lead > 55) {
        this.wallCd = this.style.wallRest;
        this.wallIn = this.rand() < this.skill.walls * this.style.walls ? 0.45 + this.rand() * 0.4 : 0;
      }
      if (this.wallIn > 0 && (this.wallIn -= dt) <= 0) inp.wall = sees;
      if (this.mode === 'fight' && sees) this.fight(w, me, foe, d, inp, dt);
      else if (this.mode === 'heal') {
        inp.heal = true;
        if (me.hp > 92 || me.lead < 1) this.think = 0;
      } else this.travel(w, me, inp, dt);
      // Dig up spent lead when it's quiet.
      if (
        !sees &&
        this.unseen > 1 &&
        this.wary <= 0 &&
        this.mode !== 'heal' &&
        me.lead < 120 &&
        w.slugs.length &&
        w.canDig(me)
      )
        inp.dig = true;
      this.tricks(w, me, foe, sees, hurt, inp, dt);
    }
    this.lastHp = me.hp;
    this.aim(w, me, foe, sees, d, inp, dt);
    return inp;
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
    const { guess, lost, reaction } = this.skill,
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
    let best = now ?? w.enemies(me)[0],
      low = Infinity;
    for (const q of w.enemies(me)) {
      if (!q.alive) continue;
      const crowd = this.pool.filter(
        b => b && b !== this && b.target === q.id && w.players[b.id].alive,
      ).length;
      const seen = this.faces(me, q) && (this.los(w, eye, headOf(q)) || this.los(w, eye, chestOf(q)));
      const cost = dist(me.pos, q.pos) + crowd * 7 - (seen ? 30 : 0) - (q.id === this.target ? 6 : 0);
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

  private reset(me: Player) {
    this.life = me.life;
    this.target = -1;
    this.roam = null;
    this.yaw = me.yaw;
    this.pitch = 0;
    this.path = [];
    this.goal = null;
    this.noWay = [];
    this.known = null;
    this.trail = [];
    this.seenFor = 0;
    this.sees = false;
    this.hint = null;
    this.lost = this.wary = this.heardT = this.flinch = 0;
    this.unseen = 9;
    this.lastHp = 100;
    this.wallIn = 0;
    this.mode = 'hunt';
    this.duck = this.slideHold = this.charge = 0;
    this.plan = this.style.guns[Math.floor(this.rand() * this.style.guns.length)];
  }

  private los(w: World, a: V3, b: V3) {
    const d = dist(a, b);
    return !raycast(w.boxes, a, norm(sub(b, a)), d);
  }

  /** Somewhere on the point, or on the next one when this one is about to close. */
  private spot(w: World) {
    const next = w.zone!.open && w.zone!.t < 5 + this.style.crowd * 2 ? 1 : 0,
      c = w.zoneAt(next);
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

  private decide(w: World, me: Player, foe: Player, sees: boolean) {
    const low = me.hp < this.style.heal,
      canHeal = me.lead >= 15;
    if (low && canHeal && !sees && this.wary > 0 && this.lost <= 0 && this.known) {
      // Hit by someone it can't find: away first, heal after.
      if (this.mode !== 'hide' || !this.goal) this.goal = this.cover(w, me, this.known);
      this.mode = this.goal ? 'hide' : 'hunt';
      if (!this.goal) this.goal = this.known;
      return;
    }
    if (low && canHeal && !sees && this.unseen > 0.5) {
      this.mode = 'heal';
      return;
    }
    if (this.mode === 'heal' && !sees && me.hp < 90 && canHeal) return;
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
    const piles = w.pickups.filter(p => p.rest && !this.noWay.some(n => dist(n.at, p.pos) < 1));
    const saving = this.style.sniper && !me.owned.has('sniper');
    if (me.lead < (w.zone ? 40 : saving ? 130 : 70) && piles.length) {
      piles.sort((a, b) => dist(a.pos, me.pos) - dist(b.pos, me.pos));
      this.mode = 'loot';
      this.goal = piles[0].pos;
      return;
    }
    this.mode = 'hunt';
    if (w.zone) {
      // The point decides where to be. Someone close by is still worth turning on.
      const at = w.zoneAt(),
        near = this.known && dist(this.known, at) < ZONE.radius + 5 && w.inZone(me, ZONE.radius + 3);
      if (this.stop !== w.zone.i || !this.roam || dist(this.roam, me.pos) < 1.2 || w.zone.t < 5) {
        this.stop = w.zone.i;
        this.roam = this.spot(w);
      }
      this.goal = near && this.rand() < 0.5 ? this.known : this.roam;
    } else {
      // Patrol between lead piles, so lobbies spread out and keep crossing paths.
      const s = w.arena.scrap;
      if (!this.roam || dist(this.roam, me.pos) < 1.6)
        this.roam =
          w.players.length === 2 && this.rand() < 0.5
            ? copy(w.arena.centre)
            : copy(s[Math.floor(this.rand() * s.length)]);
      this.goal = this.known ?? this.roam;
    }
  }

  private cover(w: World, me: Player, foe: V3): V3 | null {
    let best: V3 | null = null,
      bs = Infinity;
    const eye = v3(foe.x, foe.y + 1.62, foe.z);
    for (let i = 0; i < 60; i++) {
      const id = this.nav.nearestNode(
        v3(me.pos.x + (this.rand() - 0.5) * 24, me.pos.y, me.pos.z + (this.rand() - 0.5) * 24),
      );
      if (id < 0) continue;
      const n = this.nav.nodes[id];
      const d = dist(n, me.pos);
      if (d > 13 || d < 1.5 || Math.abs(n.y - me.pos.y) > 1) continue;
      if (this.los(w, eye, v3(n.x, n.y + 1.3, n.z))) continue;
      const score = d - dist(n, foe) * 0.4;
      if (score < bs) {
        bs = score;
        best = v3(n.x, n.y, n.z);
      }
    }
    return best;
  }

  private pickWeapon(me: Player, d: number, sees: boolean, inp: Input) {
    if (me.forge) return;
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
    const can = (w: WeaponId) => me.owned.has(w) && me.lead >= WEAPONS[w].perShot * 2;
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
      if (this.rand() < this.style.jump) inp.jump = true;
      // Across open ground a charge only gets you shot.
      if (d > this.reach(me) + 4 && d < CHARGE && this.rand() < this.style.charge * (0.4 + this.skill.tech))
        this.charge = 0.9;
    }
    const ideal = this.reach(me);
    this.charge = d > ideal + 1 ? this.charge - dt : 0;
    const to = norm(v3(foe.pos.x - me.pos.x, 0, foe.pos.z - me.pos.z));
    const fwd = clamp((d - ideal) / 4, -0.7, 1);
    let mx = to.x * fwd - to.z * this.strafeDir * 0.9,
      mz = to.z * fwd + to.x * this.strafeDir * 0.9;
    // Fight from the point, or on the way to it.
    if (w.zone && !w.inZone(me, ZONE.radius * 0.75)) {
      const at = w.zoneAt(),
        x = at.x - me.pos.x,
        z = at.z - me.pos.z,
        l = Math.hypot(x, z) || 1,
        pull = w.inZone(me) ? 0.7 : 1;
      mx = mx * (1 - pull * 0.6) + (x / l) * pull;
      mz = mz * (1 - pull * 0.6) + (z / l) * pull;
    }
    // Turn around rather than strafing into a wall or off a ledge.
    if (!this.nav.walkable(me.pos, v3(me.pos.x + mx, me.pos.y, me.pos.z + mz), w.walls)) {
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
    this.repath -= dt;
    if (this.repath <= 0 && me.grounded) {
      this.repath = 0.5 + this.rand() * 0.2;
      this.path = this.nav.findPath(me.pos, this.goal, w.walls);
      this.pathI = 0;
      if (!this.path.length && dist(this.goal, me.pos) > 1) {
        // Waiting here for a way to open could take all match.
        this.noWay.push({ at: copy(this.goal), until: w.time + 12 });
        this.known = this.roam = null;
        this.think = 0;
      }
    }
    if (this.pathI >= this.path.length) return;
    // Aim for the furthest point we can walk to directly: this is what makes the route look natural.
    let next = this.path[this.pathI];
    for (let i = this.pathI; i < Math.min(this.path.length, this.pathI + 24); i++) {
      if (me.grounded && this.nav.walkable(me.pos, this.path[i], w.walls)) {
        next = this.path[i];
        this.pathI = i;
      } else if (i > this.pathI + 4) break;
    }
    const dx = next.x - me.pos.x,
      dz = next.z - me.pos.z,
      h = Math.hypot(dx, dz);
    if (h < 0.3 && this.pathI < this.path.length - 1) {
      this.pathI++;
      next = this.path[this.pathI];
    }
    const mx = next.x - me.pos.x,
      mz = next.z - me.pos.z,
      l = Math.hypot(mx, mz) || 1;
    if (h < 0.3 && this.pathI >= this.path.length - 1) {
      this.think = 0;
      if (this.mode === 'hunt') this.known = null;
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
      const fresh = 1 + 1.6 * clamp(1 - (this.seenFor - k.reaction) / k.settle, 0, 1);
      // Through a scope people wait for the shot instead of spraying at it.
      const e =
        k.error *
        (me.weapon === 'sniper' ? STEADY : 1) *
        fresh *
        (1 + this.flinch * k.guess) *
        (0.75 + Math.hypot(foe.vel.x, foe.vel.z) / 14);
      this.wobT = [(this.rand() - 0.5) * 2 * e, (this.rand() - 0.5) * 1.3 * e];
    }
    for (const i of [0, 1]) this.wob[i] += (this.wobT[i] - this.wob[i]) * Math.min(1, dt * 7);

    let yaw = this.yaw,
      pitch = 0,
      glance = false;
    const tracking = sees;
    if (tracking) {
      const now = this.aimHead ? headOf(foe) : chestOf(foe);
      // A scope is held ahead of someone moving, so less of the delay shows.
      const late = this.trail[me.weapon === 'sniper' ? this.trail.length >> 1 : 0];
      const a = anglesOf(sub(add(now, sub(late, foe.pos)), o));
      yaw = a.yaw + this.wob[0];
      pitch = a.pitch + this.wob[1];
    } else {
      // Look where we're going, or at the last place the target was.
      const searching = ((this.wary > 0 && this.lost <= 0) || this.unseen < 1.5) && this.known,
        look =
          searching || (this.mode !== 'hunt' && this.known)
            ? this.known
            : (this.path[Math.min(this.pathI + 3, this.path.length - 1)] ?? this.known);
      if (look && Math.hypot(look.x - me.pos.x, look.z - me.pos.z) > 0.6)
        yaw = anglesOf(sub(look, me.pos)).yaw;
      // Nobody stares straight ahead: glance to the sides on the move, and sweep wider when something is out there.
      yaw += Math.sin(this.clock * (searching ? 3.4 : 1.5) + this.id) * (searching ? 0.75 : 0.5);
      // Still working out where that came from: keep facing the way it was.
      if (this.lost > 0) yaw = this.yaw;
      // Something moved at the edge of sight: the head comes round before it knows what it is looking at.
      if (this.inView && foe.alive) {
        yaw = this.seenFor > k.reaction * 0.35 ? anglesOf(sub(foe.pos, me.pos)).yaw + this.wob[0] : this.yaw;
        glance = true;
      }
    }
    const r = 1 - Math.exp(-(tracking ? k.turn : 6) * dt),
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

    if (!tracking || w.phase !== 'live' || inp.heal) return;
    // Firing stops a sprint, so a charge holds its shots until the slide.
    if (this.charge > 0 && inp.sprint && !me.sliding) return;
    const off = Math.hypot(wrapAngle(yaw - this.yaw), pitch - this.pitch);
    this.burst -= dt;
    this.rest -= dt;
    this.clickT -= dt;
    if (this.burst <= 0 && this.rest <= 0) {
      this.burst = 0.35 + this.rand() * 0.6;
      this.rest = this.burst + (1 - k.trigger) * 1.2 * this.rand();
    }
    const range = me.weapon === 'shotgun' ? 13 : 60;
    const near = me.weapon === 'sniper' ? 0.01 + 0.2 / d : 0.09 + 0.3 / d;
    if (off < near && d < range && this.burst > 0) {
      if (WEAPONS[me.weapon].auto) inp.fire = true;
      else if (this.clickT <= 0 && me.cooldown <= 0) {
        inp.fire = !me.triggerHeld;
        if (inp.fire) this.clickT = WEAPONS[me.weapon].interval + (1 - k.trigger) * 0.3;
      }
    }
    inp.ads = d > (me.weapon === 'sniper' ? 7 : 14) && me.weapon !== 'shotgun';
  }
}
