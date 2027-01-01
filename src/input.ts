import { type Action, ACTIONS, bindable, type Binds, defaults, type Toggle, WEAPON_ACTIONS } from './binds';
import { clamp } from './sim/math';
import { emptyInput, type Input } from './sim/world';

/** Milliseconds a key can be down and still count as a tap. */
const TAP = 180;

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
  private wheel = 0;
  private wheelAt = 0;
  /** A wall being aimed: when its key went down, and how far it has been turned. A quick tap skips all that. */
  private wall: { at: number; turn: number } | null = null;
  private built: { aimed: boolean; turn: number } | null = null;

  constructor(private el: HTMLElement) {
    this.bind(defaults());
    addEventListener('keydown', e => {
      if (!this.active) return;
      if (this.map.has(e.code)) e.preventDefault();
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
      const size = Math.hypot(e.movementX, e.movementY),
        before = this.lastMove;
      this.lastMove = size;
      // Without raw input some browsers report a lone huge jump. A real flick builds up, so it is never dropped.
      if (!this.raw && size > 400 && before < 40) return;
      const k = 0.0021 * this.sensitivity * this.zoom;
      this.yaw -= e.movementX * k;
      this.pitch = clamp(this.pitch - e.movementY * k * (this.invert ? -1 : 1), -1.35, 1.35);
    });
  }

  bind(b: Binds) {
    this.map.clear();
    for (const a of ACTIONS) for (const c of b[a]) if (bindable(c)) this.map.set(c, a);
    this.release();
  }

  actionOf(code: string) {
    return this.map.get(code);
  }

  /** Eighths the wall being aimed is turned, or null when none is. */
  planning() {
    const w = this.wall;
    return w && (w.turn || performance.now() - w.at > TAP) ? w.turn : null;
  }

  private lift(code: string) {
    this.down.delete(code);
    if (this.map.get(code) !== 'wall' || !this.wall) return;
    const turn = this.planning();
    this.built = { aimed: turn !== null, turn: turn ?? 0 };
    this.wall = null;
  }

  private press(code: string) {
    const a = this.map.get(code);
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
    if (a === 'wall') this.wall = { at: performance.now(), turn: 0 };
    this.taps.add(a);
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
    this.swap = 0;
    this.wall = this.built = null;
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
    if (i.mz <= 0) this.on.delete('sprint');
    i.yaw = this.yaw;
    i.pitch = this.pitch;
    i.aim = aim;
    i.jump = k('jump');
    i.sprint = k('sprint');
    i.crouch = k('crouch');
    i.fire = k('fire');
    i.ads = k('aim');
    i.heal = k('heal');
    i.dig = k('dig');
    i.select = WEAPON_ACTIONS.find(w => this.taps.has(w as Action)) ?? null;
    i.wall = !!this.built;
    i.wallAimed = !!this.built?.aimed;
    i.wallTurn = this.built?.turn ?? 0;
    this.built = null;
    i.melt = this.taps.has('melt');
    this.taps.clear();
    return i;
  }
}
