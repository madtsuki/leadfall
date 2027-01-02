import { type Action, ACTIONS, bindable, type Binds, defaults, type Toggle, WEAPON_ACTIONS } from './binds';
import { PAD, PAD_ALLOYS, PAD_DUMP, PAD_EMOTE, PAD_MELT, push } from './pad';
import { ALLOYS } from './sim/alloys';
import { EMOTES } from './sim/emotes';
import { clamp } from './sim/math';
import { emptyInput, type Input } from './sim/world';

/** Milliseconds a key can be down and still count as a tap. */
const TAP = 180;
/** Milliseconds a controller button is held to open the emotes, and a chosen emote waits for you to stand still. */
const PAD_HOLD = 300,
  PATIENCE = 1000;
/** Milliseconds both sticks are held to melt a gun, and a tapped blow waits for the last shot to be over. */
const PAD_MELTS = 500,
  PAD_DUMPS = 400,
  BLOW = 450;
/** How far the mouse goes from the middle of the emote wheel, and how far before it has picked something. */
const RING = 90,
  PICK = 26;

/** Mouse and keyboard to the same Input a bot produces. */
export class Controls {
  yaw = 0;
  pitch = 0;
  sensitivity = 1;
  aimSensitivity = 1;
  invert = false;
  /** Scales with the field of view, so a flick covers the same distance on screen at any zoom. */
  zoom = 1;
  active = false;
  /** The browser is sending raw mouse counts, with no system acceleration. */
  raw = false;
  /** Actions that switch on and off instead of being held. */
  toggles: Record<Toggle, boolean> = { sprint: false, crouch: false, aim: false };
  private map = new Map<string, Action>();
  private down = new Set<string>();
  private taps = new Set<Action>();
  private on = new Set<Action>();
  private lastMove = 0;
  /** Guns to move along by, from the wheel or its keys. Whoever samples the input takes it. */
  swap = 0;
  /** Players to move along by while you are out and watching. Fire goes on, aim goes back, and so do the gun keys. */
  watch = 0;
  private wheel = 0;
  private wheelAt = 0;
  /** A wall being aimed: when its key went down, and how far it has been turned. A quick tap skips all that. */
  private wall: { at: number; turn: number } | null = null;
  /** A controller is what was used last, and which one. */
  pad = false;
  padId = '';
  padSpeed = 1;
  /** Percent of your lead one press dumps. */
  dumpShare = 50;
  /** Hears every button, in menus too. Sticks count as the D-pad there. */
  onPad: (code: string, down: boolean) => void = () => {};
  private padDown: boolean[] = [];
  private padRest = 0;
  private stick: [number, number] = [0, 0];
  /** The emote wheel: when it was opened, and which way the mouse or stick has gone since. */
  private ring: { at: number; x: number; y: number; pad: boolean } | null = null;
  private padHeld = 0;
  private meltAt = 0;
  private dumpAt = 0;
  private blowUntil = 0;
  private chosen = { emote: 0, until: 0 };
  /** Whether the match has alloys, the one being taken on, and whether the panel is open. */
  trades = false;
  smelt = 0;
  shop = false;
  /** The alloy marked with a controller, or -1. */
  mark = -1;
  private alloy = 0;
  private alloysHeld = 0;
  /** What a tap does again. */
  private lastEmote = 1;
  private built: { aimed: boolean; turn: number } | null = null;

  constructor(private el: HTMLElement) {
    this.bind(defaults());
    addEventListener('keydown', e => {
      this.usePad(false);
      if (!this.active) return;
      if (this.map.has(e.code) || (this.shop && /^(Digit|Numpad)/.test(e.code))) e.preventDefault();
      if (!e.repeat) this.press(e.code);
    });
    addEventListener('keyup', e => this.lift(e.code));
    addEventListener('mousedown', e => {
      if (!this.active) return;
      // Side buttons would otherwise leave the page, and the middle one starts a scroll.
      if (e.button) e.preventDefault();
      this.press(`Mouse${e.button}`);
    });
    addEventListener('mouseup', e => {
      if (this.active && e.button > 2) e.preventDefault();
      this.lift(`Mouse${e.button}`);
    });
    addEventListener(
      'wheel',
      e => {
        if (!this.active || !e.deltaY) return;
        // One notch is one press. Trackpads and smooth wheels send a stream of small moves, so those add up first.
        const d = e.deltaMode ? e.deltaY * 33 : e.deltaY,
          fresh = e.timeStamp - this.wheelAt > 160 || d * this.wheel < 0;
        this.wheel = fresh ? Math.sign(d) * Math.max(80, Math.abs(d)) : this.wheel + d;
        this.wheelAt = e.timeStamp;
        if (Math.abs(this.wheel) < 80) return;
        const code = d < 0 ? 'WheelUp' : 'WheelDown';
        this.wheel = 0;
        this.press(code);
        this.lift(code);
      },
      { passive: true },
    );
    addEventListener('contextmenu', e => e.preventDefault());
    addEventListener('blur', () => this.release());
    addEventListener('mousemove', e => {
      if (!this.active) return;
      this.usePad(false);
      const size = Math.hypot(e.movementX, e.movementY),
        before = this.lastMove;
      this.lastMove = size;
      // Without raw input some browsers report a lone huge jump. A real flick builds up, so it is never dropped.
      if (!this.raw && size > 400 && before < 40) return;
      if (this.ring && !this.ring.pad) {
        const x = this.ring.x + e.movementX,
          y = this.ring.y + e.movementY,
          k = Math.min(1, RING / (Math.hypot(x, y) || 1));
        this.ring.x = x * k;
        this.ring.y = y * k;
        return;
      }
      const k = 0.0021 * this.sensitivity * this.zoom;
      this.yaw -= e.movementX * k;
      this.pitch = clamp(this.pitch - e.movementY * k * (this.invert ? -1 : 1), -1.35, 1.35);
    });
  }

  bind(b: Binds) {
    this.map.clear();
    for (const [n, a] of Object.entries(PAD)) this.map.set(`Pad${n}`, a);
    for (const a of ACTIONS) for (const c of b[a]) if (bindable(c)) this.map.set(c, a);
    this.release();
  }

  /** Told when the player changes between a controller and the mouse. */
  onSwitch: () => void = () => {};
  private usePad(on: boolean, id = this.padId) {
    if (on === this.pad && id === this.padId) return;
    this.pad = on;
    this.padId = id;
    this.mark = on && this.shop ? 0 : -1;
    this.onSwitch();
  }
  /** Once a frame. Browsers only say how a controller is when asked. `over`: an enemy is under the crosshair. */
  poll(dt: number, over: boolean) {
    const p = navigator.getGamepads?.().find(g => g?.connected && g.mapping === 'standard');
    if (!p) {
      if (this.stick[0] || this.stick[1]) this.stick = [0, 0];
      return;
    }
    const [lx, ly, rx, ry] = p.axes,
      look = push(rx ?? 0, ry ?? 0),
      far = Math.hypot(lx, ly) > 0.5,
      used = far || look[0] !== 0 || look[1] !== 0 || p.buttons.some(b => b.value > 0.5);
    if (used) this.usePad(true, p.id);
    this.stick = this.active && Math.hypot(lx, ly) > 0.3 ? [lx, ly] : [0, 0];
    const downs = p.buttons.map(b => b.value > 0.4);
    if (!this.active && far && (this.padRest -= dt) <= 0) {
      const code = Math.abs(lx) > Math.abs(ly) ? (lx < 0 ? 14 : 15) : ly < 0 ? 12 : 13;
      this.onPad(`Pad${code}`, true);
      this.padRest = 0.22;
    }
    if (!far) this.padRest = 0;
    downs.forEach((down, i) => {
      if (down === !!this.padDown[i]) return;
      const code = `Pad${i}`,
        was = this.active;
      this.onPad(code, down);
      // The press that closed a menu is not also a jump.
      if (!this.active || !was) return;
      if (this.shop && i >= 12 && i <= 15) {
        // The press that opened it is still down, and lets go without choosing anything.
        if (down) this.turn(i);
        else this.lift(code);
        return;
      }
      if (i === PAD_ALLOYS) this.alloysHeld = down && this.trades ? performance.now() : 0;
      if (i === PAD_EMOTE) {
        if (down) this.padHeld = performance.now();
        else if (this.ring?.pad) this.choose();
      }
      if (!down) this.lift(code);
      else if (PAD[i] === 'sprint') {
        this.on.add('sprint');
        this.on.delete('crouch');
      } else this.press(code);
    });
    this.padDown = downs;
    if (!this.active) return;
    if (downs[PAD_EMOTE] && this.padHeld && performance.now() - this.padHeld > PAD_HOLD) {
      this.ring = { at: this.padHeld, x: 0, y: 0, pad: true };
      this.padHeld = 0;
    }
    if (downs[PAD_ALLOYS] && this.alloysHeld && performance.now() - this.alloysHeld > PAD_HOLD) {
      this.alloysHeld = 0;
      this.trade();
      if (this.shop) this.mark = Math.max(0, this.mark);
    }
    if (!PAD_MELT.every(i => downs[i])) this.meltAt = 0;
    else if (!this.meltAt) this.meltAt = performance.now();
    else if (performance.now() - this.meltAt > PAD_MELTS) {
      this.taps.add('melt');
      this.meltAt = Infinity;
    }
    if (!PAD_DUMP.every(i => downs[i])) this.dumpAt = 0;
    else if (!this.dumpAt) this.dumpAt = performance.now();
    else if (performance.now() - this.dumpAt > PAD_DUMPS) {
      this.taps.add('dump');
      this.dumpAt = Infinity;
    }
    if (this.ring?.pad) {
      // Letting go of the stick keeps what it last pointed at.
      if (Math.hypot(rx, ry) > 0.5) Object.assign(this.ring, { x: rx * RING, y: ry * RING });
      return;
    }
    // Slower over an enemy: a thumb can't stop as precisely as a hand.
    const k = this.padSpeed * this.zoom * (over ? 0.5 : 1) * dt;
    this.yaw -= look[0] * 4.2 * k;
    this.pitch = clamp(this.pitch - look[1] * 2.6 * k * (this.invert ? -1 : 1), -1.35, 1.35);
  }

  actionOf(code: string) {
    return this.map.get(code);
  }

  /** Eighths the wall being aimed is turned, or null when none is. */
  planning() {
    const w = this.wall;
    return w && (w.turn || performance.now() - w.at > TAP) ? w.turn : null;
  }

  /** The emote wheel, once it is clear that it is wanted: which slice is picked, or -1. */
  emoting(): { pick: number } | null {
    const r = this.ring;
    if (!r) return null;
    const pick =
      Math.hypot(r.x, r.y) < PICK
        ? -1
        : Math.round((Math.atan2(r.x, -r.y) / (Math.PI * 2)) * EMOTES.length + EMOTES.length) % EMOTES.length;
    return pick >= 0 || performance.now() - r.at > TAP ? { pick } : null;
  }
  private choose() {
    const open = this.emoting(),
      emote = open ? open.pick + 1 : this.lastEmote;
    this.ring = null;
    if (!emote) return;
    this.lastEmote = emote;
    this.on.clear();
    this.chosen = { emote, until: performance.now() + PATIENCE };
  }

  /** Opens the panel or closes it. With one being taken on, calls that off instead. */
  private trade() {
    if (!this.trades) return;
    if (this.smelt) this.alloy = this.smelt;
    else this.shop = !this.shop;
  }
  /** The D-pad, while the panel is open. */
  private turn(button: number) {
    if (button === 13) this.shop = false;
    else if (button === 12) this.alloy = this.mark + 1;
    else this.mark = (this.mark + (button === 15 ? 1 : -1) + ALLOYS.length) % ALLOYS.length;
  }

  private lift(code: string) {
    this.down.delete(code);
    if (this.map.get(code) === 'emote' && this.ring && !this.ring.pad) this.choose();
    if (this.map.get(code) !== 'wall' || !this.wall) return;
    const turn = this.planning();
    this.built = { aimed: turn !== null, turn: turn ?? 0 };
    this.wall = null;
  }

  private press(code: string) {
    const a = this.map.get(code);
    if (a === 'alloys') return this.trade();
    // With the panel open the numbers choose from it, whatever else they do.
    const n = this.shop && /^(?:Digit|Numpad)([1-9])$/.exec(code);
    if (n && +n[1] <= ALLOYS.length) {
      this.alloy = +n[1];
      return;
    }
    if (this.ring && (a === 'aim' || a === 'fire')) {
      this.ring = null;
      return;
    }
    if (this.wall && a === 'aim') {
      this.wall = null;
      return;
    }
    if (this.wall && (a === 'nextGun' || a === 'lastGun')) {
      this.wall.turn += a === 'nextGun' ? 1 : -1;
      return;
    }
    this.down.add(code);
    if (!a) return;
    if (a === 'emote') this.ring = { at: performance.now(), x: 0, y: 0, pad: false };
    if (a === 'wall') this.wall = { at: performance.now(), turn: 0 };
    this.taps.add(a);
    if (a === 'melee') this.blowUntil = performance.now() + BLOW;
    if (a === 'fire' || a === 'nextGun') this.watch++;
    if (a === 'aim' || a === 'lastGun') this.watch--;
    if (a === 'nextGun') this.swap++;
    if (a === 'lastGun') this.swap--;
    if (a in this.toggles && this.toggles[a as Toggle]) {
      if (!this.on.delete(a)) this.on.add(a);
      this.taps.delete(a);
    }
    // Jumping or breaking into a sprint stands you up, so a toggled crouch never gets in the way.
    if (a === 'jump' || a === 'sprint') this.on.delete('crouch');
  }

  release() {
    this.down.clear();
    this.taps.clear();
    this.on.clear();
    this.swap = this.watch = 0;
    this.wall = this.built = this.ring = null;
    this.shop = false;
    this.alloy = this.alloysHeld = 0;
    this.chosen.emote = this.padHeld = this.meltAt = this.dumpAt = this.blowUntil = 0;
  }
  get locked() {
    return document.pointerLockElement === this.el;
  }

  /** One simulation tick's worth of input. Taps shorter than a tick are kept until a tick sees them. */
  sample(aim: Input['aim']): Input {
    const held = new Set<Action>([...this.taps, ...this.on]);
    for (const c of this.down) {
      const a = this.map.get(c);
      if (a && !(a in this.toggles && this.toggles[a as Toggle])) held.add(a);
    }
    const k = (a: Action) => held.has(a),
      i = emptyInput();
    i.mx = +k('right') - +k('left');
    i.mz = +k('forward') - +k('back');
    const [sx, sy] = this.stick;
    if (sx || sy) {
      const l = Math.hypot(sx, sy);
      i.mx = Math.round(sx / l);
      i.mz = Math.round(-sy / l);
    }
    if (i.mz <= 0) this.on.delete('sprint');
    i.yaw = this.yaw;
    i.pitch = this.pitch;
    i.aim = aim;
    i.jump = k('jump');
    i.sprint = k('sprint');
    i.crouch = k('crouch');
    i.fire = k('fire');
    i.melee = k('melee') || performance.now() < this.blowUntil;
    i.ads = k('aim');
    i.heal = k('heal');
    i.dig = k('dig');
    i.select = WEAPON_ACTIONS.find(w => this.taps.has(w as Action)) ?? null;
    i.wall = !!this.built;
    i.wallAimed = !!this.built?.aimed;
    i.wallTurn = this.built?.turn ?? 0;
    this.built = null;
    i.melt = this.taps.has('melt');
    i.alloy = this.alloy;
    this.alloy = 0;
    i.dump = this.taps.has('dump') ? this.dumpShare : 0;
    // Picked on the run: it starts as soon as you let go of the keys.
    if (this.chosen.emote && !i.mx && !i.mz && !i.jump && !i.crouch) {
      if (performance.now() < this.chosen.until) i.emote = this.chosen.emote;
      this.chosen.emote = 0;
    }
    this.taps.clear();
    return i;
  }
}
