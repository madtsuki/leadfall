import * as THREE from 'three';
import { type Box, inTurn, near } from '../sim/arena';
import { MOVE, WEAPONS, type WeaponId } from '../sim/config';
import { clamp, damp, lerp, wrapAngle } from '../sim/math';
import { ALLOY, type Build } from '../sim/alloys';
import { type Player, slimOf } from '../sim/world';
import { buildGun, type Gun } from './guns';
import type { Hat, HatColor, HatWay } from '../hats';
import { emoteOf } from '../sim/emotes';
import { type Climb, climbAt, climbFor } from './climbs';
import { danceAt, type Move, type Spot } from './dances';
import { buildHat, free } from './hats';
import { buildKit, type Kit } from './kit';
import { COLOR } from './palette';
import { CASTER, matte } from './surface';

const V = THREE.Vector3;
type Vec = THREE.Vector3;
const UP = new V(0, 1, 0);

/** Joint indices. The whole figure is these 15 points; bones are tubes drawn between them. */
const J = {
  head: 0,
  neck: 1,
  pelvis: 2,
  shL: 3,
  elL: 4,
  haL: 5,
  shR: 6,
  elR: 7,
  haR: 8,
  hiL: 9,
  knL: 10,
  foL: 11,
  hiR: 12,
  knR: 13,
  foR: 14,
} as const;
const BONES: [number, number][] = [
  [J.neck, J.pelvis],
  [J.neck, J.head],
  [J.neck, J.shL],
  [J.neck, J.shR],
  [J.shL, J.elL],
  [J.elL, J.haL],
  [J.shR, J.elR],
  [J.elR, J.haR],
  [J.pelvis, J.hiL],
  [J.pelvis, J.hiR],
  [J.hiL, J.knL],
  [J.knL, J.foL],
  [J.hiR, J.knR],
  [J.knR, J.foR],
];
/** Extra ragdoll links that stop the body folding through itself. */
const BRACES: [number, number][] = [
  [J.shL, J.pelvis],
  [J.shR, J.pelvis],
  [J.shL, J.shR],
  [J.hiL, J.hiR],
  [J.head, J.pelvis],
  [J.neck, J.hiL],
  [J.neck, J.hiR],
];

const TUBE = 0.043,
  HEAD = 0.165;
const LEG = 0.47,
  ARM = 0.3;

/** Damped spring: gives landings, recoil and leans their overshoot. */
class Spring {
  x = 0;
  v = 0;
  constructor(
    private k: number,
    private c: number,
  ) {}
  step(target: number, dt: number) {
    // Substep so the spring behaves the same at 30 and 240 fps.
    for (let left = Math.min(dt, 0.1); left > 0; left -= 1 / 240) {
      const h = Math.min(left, 1 / 240);
      this.v += ((target - this.x) * this.k - this.v * this.c) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** A blow's path: one tilted ring round the chest, high on the right. Angles run from straight ahead towards the right. */
const TILT = 0.55,
  FORE = [1.5, -1.05],
  BACK = [-1.2, 1.35],
  /** Seconds the gun takes to cross, and until the trail has caught up with it. */
  CROSS = 0.13,
  TRAIL = 0.27;

/**
 * The trail a blow leaves: a hard-edged crescent in the drawn style, with an inked rim so it shows against pale stone. It
 * stands up like the side of a bowl: lying flat, it would be edge-on to the camera behind you.
 */
function buildTrail() {
  const steps = 40,
    spots: number[] = [],
    along: number[] = [],
    faces: number[] = [];
  for (let i = 0; i <= steps; i++) {
    for (const v of [0, 1]) {
      spots.push(i / steps, v, 0);
      along.push(i / steps, v);
    }
    if (i < steps) faces.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(spots, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(along, 2));
  g.setIndex(faces);
  const m = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
    uniforms: {
      from: { value: 0 },
      to: { value: 0 },
      far: { value: 1 },
      head: { value: 0 },
      tail: { value: 0 },
    },
    vertexShader: `
      uniform float from, to, far;
      varying vec2 at;
      void main() {
        at = uv;
        float a = mix(from, to, uv.x), r = mix(far * 0.72, far, uv.y);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(sin(a) * r, (0.78 - uv.y) * 0.5 - sin(uv.x * 3.14159) * 0.13, -cos(a) * r, 1.0);
      }`,
    fragmentShader: `
      uniform float head, tail;
      varying vec2 at;
      void main() {
        float x = (at.x - tail) / max(head - tail, 0.001);
        if (x < 0.0 || x > 1.0) discard;
        // Thin where it began, widest behind the gun, and round to a point at it.
        float wide = 1.05 * pow(x, 1.4) * (1.0 - pow(x, 7.0)) * smoothstep(0.0, 0.5, head - tail),
          d = at.y - (1.0 - wide), e = fwidth(at.y) * 1.2;
        float body = smoothstep(0.0, e, d);
        float rim = 1.0 - smoothstep(0.05, 0.05 + e, min(d, 1.0 - at.y));
        gl_FragColor = vec4(mix(vec3(1.0, 0.985, 0.95), vec3(0.11, 0.11, 0.13), rim), body * 0.94);
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return { mesh, set: m.uniforms };
}
const tmpA = new V(),
  tmpB = new V(),
  tmpC = new V(),
  FRAME = new THREE.Matrix4();

/** Two-bone IK. Moves `end` into reach if the target is too far. */
function limb(root: Vec, end: Vec, mid: Vec, length: number, pole: Vec) {
  const d = tmpA.subVectors(end, root);
  let l = d.length();
  const max = length * 2 * 0.995;
  if (l > max) {
    d.multiplyScalar(max / l);
    l = max;
    end.copy(root).add(d);
  }
  if (l < 1e-4) {
    mid.copy(root).addScaledVector(pole, length);
    return;
  }
  d.multiplyScalar(1 / l);
  const bend = tmpB.copy(pole).addScaledVector(d, -pole.dot(d));
  if (bend.lengthSq() < 1e-6) bend.set(0, 0, 1).addScaledVector(d, -d.z);
  bend.normalize();
  mid
    .copy(root)
    .addScaledVector(d, l / 2)
    .addScaledVector(bend, Math.sqrt(Math.max(0, length * length - (l * l) / 4)));
}

export class Stickman {
  readonly group = new THREE.Group();
  readonly joints: Vec[] = Array.from({ length: 15 }, () => new V());
  readonly muzzle = new V();
  readonly gunDir = new V(0, 0, -1);
  /** Fires when a foot touches down, for footsteps and dust. */
  onStep: ((pos: Vec, speed: number) => void) | null = null;

  private last: Vec[] = Array.from({ length: 15 }, () => new V());
  /** Body parts are posed one by one but drawn four calls to a body, one per shape. */
  private bones: THREE.Object3D[] = [];
  private balls: THREE.Object3D[] = [];
  private toes: THREE.Object3D[] = [];
  /** Round the whole body, so people out of view cost nothing to draw. */
  private bounds = new THREE.Sphere(new V(), 1.6);
  private shapes: { mesh: THREE.InstancedMesh; parts: THREE.Object3D[] }[] = [];
  private band: THREE.Group | null = null;
  private cloth: ReturnType<typeof matte> | null = null;
  private ink: ReturnType<typeof matte>;
  private guns: Record<WeaponId, Gun>;
  private orb: THREE.Mesh;
  private shown: WeaponId = 'pistol';
  private draw = 1;

  private phase = 0;
  private footDown = [true, true];
  private hipYaw = 0;
  private turning = false;
  private stepLift = 0;
  private w = {
    move: 0,
    run: 0,
    air: 0,
    slide: 0,
    crouch: 0,
    heal: 0,
    dig: 0,
    forge: 0,
    sprint: 0,
    mantle: 0,
    ads: 0,
    aim: 0,
    emote: 0,
  };
  /** The emote being done, for how long, and which way the body faced when it began: looking around doesn't turn it. */
  private dance = { emote: 0, t: 0, yaw: 0 };
  /** The climb being done, or just finished: the body comes out of it over the next few frames. */
  private climb: {
    kind: Climb;
    mirror: boolean;
    on: boolean;
    t: number;
    yaw: number;
    edge: Vec;
    up: number;
    past: number;
  } | null = null;
  private climbed = 0;
  /** The speed they lately had: a wall takes it away before their hands reach the top. */
  private pace = 0;
  private dir = new V(0, 0, -1);
  private squash = new Spring(260, 20);
  private kick = new Spring(420, 26);
  private leanX = new Spring(90, 14);
  private leanZ = new Spring(90, 14);
  private flinchX = new Spring(230, 15);
  private flinchZ = new Spring(230, 15);
  private lastVel = new V();
  /** Seconds since the last blow began, which way it went (1 is from the right), and how long it still sticks on what it hit. */
  private blow = 9;
  private hand = -1;
  private stuck = 0;
  private trail = buildTrail();
  private flash = 0;
  private time = Math.random() * 9;
  private rag: { old: Vec[]; links: [number, number, number][]; acc: number } | null = null;
  private fresh = true;
  private slim = 1;
  private hat: THREE.Group | null = null;
  private hatCloth: THREE.Material[] = [];
  private kit: Kit | null = null;
  private build: Build = 0;
  /** What alloys do to the body right now: glass hides it, a kill stokes the furnace. */
  private glass = 1;
  private rest: THREE.Material[] | null = null;

  constructor(color: number, banded: boolean) {
    this.ink = matte({
      color,
      roughness: 0.62,
      metalness: 0,
      emissive: 0,
    });
    const tube = new THREE.CylinderGeometry(TUBE, TUBE, 1, 10, 1, true),
      ball = new THREE.SphereGeometry(TUBE, 10, 6);
    const make = (g: THREE.BufferGeometry, n: number) => {
      const mesh = new THREE.InstancedMesh(g, this.ink, n),
        parts = Array.from({ length: n }, () => new THREE.Object3D());
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.layers.enable(CASTER);
      mesh.boundingSphere = this.bounds;
      this.group.add(mesh);
      this.shapes.push({ mesh, parts });
      return parts;
    };
    this.bones = make(tube, BONES.length);
    this.balls = [...make(new THREE.SphereGeometry(HEAD, 20, 14), 1), ...make(ball, 14)];
    const toe = new THREE.CapsuleGeometry(TUBE * 1.05, 0.13, 4, 8)
      .rotateX(Math.PI / 2)
      .translate(0, 0, -0.07);
    this.toes = make(toe, 2);
    if (banded) {
      // The rival is marked by shape as well as colour.
      this.band = new THREE.Group();
      const cloth = (this.cloth = matte({
        color: COLOR.band,
        roughness: 0.9,
        side: THREE.DoubleSide,
      }));
      const ring = new THREE.Mesh(
        new THREE.CylinderGeometry(HEAD * 1.03, HEAD * 1.03, 0.055, 24, 1, true),
        cloth,
      );
      ring.position.y = 0.035;
      this.band.add(ring);
      for (const s of [-1, 1]) {
        const tail = new THREE.Mesh(new THREE.PlaneGeometry(0.045, 0.24).translate(0, -0.12, 0), cloth);
        tail.position.set(s * 0.025, 0.04, HEAD);
        tail.rotation.set(-0.7, 0, s * 0.18);
        this.band.add(tail);
      }
      this.group.add(this.band);
    }
    this.guns = {
      pistol: buildGun('pistol'),
      smg: buildGun('smg'),
      shotgun: buildGun('shotgun'),
      sniper: buildGun('sniper'),
    };
    for (const g of Object.values(this.guns)) this.group.add(g.group);
    this.orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.09, 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xff9a3c }),
    );
    this.group.add(this.orb, this.trail.mesh);
  }

  get dead() {
    return !!this.rag;
  }
  /** Knock the upper body back along the shot, harder for bigger hits. */
  hit(dir: { x: number; z: number }, damage: number) {
    this.flash = 1;
    const k = 3 + Math.min(7, damage * 0.12);
    this.flinchX.v += dir.x * k;
    this.flinchZ.v += dir.z * k;
  }
  land(speed: number) {
    this.squash.v -= Math.min(4.2, speed * 0.33);
  }
  jump() {
    this.squash.v += 1.6;
  }
  shot(power: number) {
    this.kick.v += power;
  }

  /**
   * Hits out with the gun. Blows land at once, so the arm is there within a few frames and takes its time coming back.
   * Blows in a row go back and forth. Gives the way this one goes: 1 from the right, -1 from the left.
   */
  swing(hit = false) {
    this.hand = this.blow < 1.1 ? -this.hand : 1;
    this.blow = 0;
    this.stuck = hit ? 0.05 : 0;
    return this.hand;
  }

  /** Frees everything this body put on the graphics card. */
  dispose() {
    this.group.removeFromParent();
    this.group.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      if (o instanceof THREE.InstancedMesh) o.dispose();
      o.geometry.dispose();
      for (const m of [o.material].flat()) m.dispose();
    });
  }

  /** Another color, and the cloth round the head to go with it. */
  /** How dark it is. A body never gets lost in a shadow: it keeps a little light of its own. */
  night = 0;
  private shine() {
    this.ink.emissive
      .copy(this.ink.color)
      .multiplyScalar(0.3 * this.night)
      .addScalar(this.flash * 0.9);
  }
  paint(color: number) {
    this.ink.color.setHex(color);
    this.cloth?.color.setHex(COLOR.band);
  }

  /** Puts a hat on, or takes it off. */
  wear(hat: Hat, color: HatColor, way: HatWay = 'front') {
    if (this.hat) {
      this.hat.removeFromParent();
      free(this.hat);
    }
    this.hat = hat === 'none' ? null : buildHat(hat, color, HEAD, way);
    const cloth = new Set<THREE.Material>();
    this.hat?.traverse(o => o instanceof THREE.Mesh && cloth.add(o.material as THREE.Material));
    this.hatCloth = [...cloth];
    if (this.hat) this.group.add(this.hat);
  }

  /** Puts on what their alloys look like. */
  dress(b: Build) {
    if (b === this.build) return;
    this.build = b;
    for (const o of this.kit?.all ?? []) {
      o.removeFromParent();
      free(o);
    }
    this.kit = b ? buildKit(b, TUBE, HEAD) : null;
    if (this.kit) this.group.add(...this.kit.all);
    this.rest = null;
    this.glass = 1;
  }

  /** `glass` is how much is left of somebody see-through, gun and all. `o` fades only the body. */
  setOpacity(o: number, glass = 1) {
    const body = o * glass;
    for (const m of this.hatCloth) {
      m.transparent = body < 1;
      m.opacity = body;
    }
    this.group.visible = body > 0.02;
    this.ink.transparent = body < 1;
    this.ink.opacity = body;
    if (glass === this.glass) return;
    if (!this.rest) {
      const own = new Set<THREE.Material>();
      for (const part of [...Object.values(this.guns).map(g => g.group), this.band, ...(this.kit?.all ?? [])])
        part?.traverse(q => q instanceof THREE.Mesh && own.add(q.material as THREE.Material));
      this.rest = [...own];
    }
    for (const m of this.rest) {
      const k = glass * ((m.userData.base as number | undefined) ?? 1);
      m.transparent = k < 1;
      m.opacity = k;
    }
    // What can hardly be seen throws no shadow either.
    if (glass < 0.6 !== this.glass < 0.6)
      this.group.traverse(
        q =>
          q instanceof THREE.Mesh &&
          q !== this.orb &&
          q !== this.trail.mesh &&
          (glass < 0.6 ? q.layers.disable(CASTER) : q.layers.enable(CASTER)),
      );
    this.glass = glass;
  }

  reset() {
    this.rag = null;
    this.blow = 9;
    this.trail.mesh.visible = false;
    this.fresh = true;
    this.climb = null;
    this.w.mantle = 0;
    this.footDown = [true, true];
  }

  update(p: Player, pos: Vec, dt: number) {
    this.slim = this.fresh ? slimOf(p.hp) : damp(this.slim, slimOf(p.hp), 14, dt);
    this.flash = Math.max(0, this.flash - dt * 9);
    this.shine();
    if (dt <= 0) return;
    for (let i = 0; i < 15; i++) this.last[i].copy(this.joints[i]);
    this.pose(p, pos, dt);
    const kit = this.kit;
    if (kit?.shield) kit.shield.visible = p.shield > 0.5;
    if (kit?.helm) kit.helm.visible = p.helm;
    if (kit?.vent) kit.vent.emissiveIntensity = p.stoke > 0 ? 2.6 : 0.7 + 0.15 * Math.sin(this.time * 7);
    if (this.fresh) {
      this.fresh = false;
      for (let i = 0; i < 15; i++) this.last[i].copy(this.joints[i]);
    }
    this.draw_();
  }

  private pose(p: Player, pos: Vec, dt: number) {
    this.time += dt;
    this.blow += dt;
    // The gun bites for a moment in whatever it hits.
    if (this.stuck > 0 && this.blow > 0.05) {
      this.blow -= Math.min(dt, this.stuck);
      this.stuck -= dt;
    }
    // How much the blow has hold of the body, how far across it has got, and the step that goes with it.
    const back = this.hand,
      hold = clamp(this.blow / 0.025, 0, 1) * (1 - smooth(clamp((this.blow - 0.19) / 0.23, 0, 1))),
      across = 1 - (1 - clamp(this.blow / CROSS, 0, 1)) ** 2.4,
      step = smooth(clamp(this.blow / 0.08, 0, 1)) * (1 - smooth(clamp((this.blow - 0.24) / 0.22, 0, 1)));
    const w = this.w,
      j = this.joints;
    const vx = p.mantle ? 0 : p.vel.x,
      vz = p.mantle ? 0 : p.vel.z,
      speed = Math.hypot(vx, vz);
    const go = (k: keyof typeof w, on: boolean | number, rate = 12) => {
      w[k] = damp(w[k], Number(on), rate, dt);
    };
    go('move', clamp(speed / 1.6, 0, 1), 24);
    go('run', clamp(speed / MOVE.sprint, 0, 1.1), 20);
    go('air', !p.grounded && !p.mantle && p.airTime > 0.04, p.grounded ? 26 : 18);
    go('slide', p.sliding, 24);
    go('crouch', p.crouching, 22);
    go('heal', p.healing > 0, 11);
    go('dig', p.digging, 13);
    go('forge', !!p.forge || p.smelt > 0, 11);
    go('sprint', p.sprinting && p.grounded, 16);
    // Out of it gently, unless the gun is wanted.
    go('mantle', !!p.mantle, p.mantle ? 30 : p.sinceShot < 0.2 || this.blow < 0.2 || p.ads ? 45 : 17);
    if (!p.mantle) this.pace = Math.max(speed, this.pace - 14 * dt);
    const climb = this.climbing(p, pos);
    go('ads', p.ads, 28);
    go('emote', p.emote > 0, p.emote ? 12 : 18);
    go('aim', p.sinceShot < 0.5 || p.ads, 14);

    if (p.emote && p.emote !== this.dance.emote)
      this.dance = { emote: p.emote, t: 0, yaw: w.emote > 0.3 ? this.dance.yaw : p.yaw };
    else this.dance.t += dt;
    if (!p.emote && w.emote < 0.02) this.dance.emote = w.emote = 0;
    const emote = emoteOf(this.dance.emote),
      move = emote && danceAt(emote, this.dance.t);

    // ---- facing: hips follow travel, the torso follows the aim
    // Climbing, the whole body squares up to the wall, wherever you look.
    const yaw = climb ? p.yaw + wrapAngle(climb.yaw - p.yaw) * w.mantle : p.yaw;
    const fwd = new V(-Math.sin(yaw), 0, -Math.cos(yaw)),
      right = new V(-fwd.z, 0, fwd.x);
    if (climb?.on) this.dir.set(-Math.sin(climb.yaw), 0, -Math.cos(climb.yaw));
    if (speed > 0.4) this.dir.lerp(tmpC.set(vx / speed, 0, vz / speed), 1 - Math.exp(-16 * dt)).normalize();
    let hip = yaw;
    if (climb?.on) this.hipYaw = yaw;
    else if (speed > 0.6) {
      let rel = wrapAngle(Math.atan2(-vx, -vz) - p.yaw);
      if (Math.abs(rel) > 1.85) rel = wrapAngle(rel + Math.PI); // backpedal instead of spinning round
      hip = p.yaw + clamp(rel, -1.1, 1.1) * 0.75;
      this.turning = true;
    } else {
      const off = Math.abs(wrapAngle(p.yaw - this.hipYaw));
      if (off > 0.65) this.turning = true;
      if (off < 0.06) this.turning = false;
      if (!this.turning) hip = this.hipYaw;
    }
    const before = this.hipYaw;
    this.hipYaw += wrapAngle(hip - this.hipYaw) * (1 - Math.exp(-13 * dt));
    this.stepLift = damp(
      this.stepLift,
      speed < 0.6 ? clamp(Math.abs(this.hipYaw - before) / dt / 5, 0, 1) : 0,
      14,
      dt,
    );
    const hf = new V(-Math.sin(this.hipYaw), 0, -Math.cos(this.hipYaw)),
      hr = new V(-hf.z, 0, hf.x);

    // ---- gait: a planted foot moves back exactly as fast as the body moves forward, so it never skates
    const r = clamp(w.run, 0, 1);
    const stride = lerp(0.6, 1.02, r) * (1 - 0.35 * w.crouch),
      stance = lerp(0.62, 0.29, r);
    if (p.grounded && !p.sliding) this.phase = (this.phase + (speed * dt * stance) / stride) % 1;
    const foot = (i: 0 | 1, out: Vec) => {
      const s = i ? 1 : -1,
        ph = (this.phase + i * 0.5) % 1;
      let off: number,
        lift = 0;
      if (ph < stance) off = 0.5 - ph / stance;
      else {
        const u = (ph - stance) / (1 - stance);
        off = -0.5 + smooth(u);
        lift = Math.sin(Math.PI * Math.pow(u, 0.8)) * lerp(0.1, 0.36, r);
      }
      const down = ph < stance;
      if (down && !this.footDown[i] && p.grounded && !p.sliding && speed > 1.5)
        this.onStep?.(tmpC.copy(pos), speed);
      this.footDown[i] = down;
      out.copy(pos).addScaledVector(hr, s * lerp(0.12, 0.075, r));
      out.addScaledVector(this.dir, (off * stride - 0.05 * r) * w.move);
      // Standing: a slight staggered stance reads better than feet together.
      out.addScaledVector(hf, (i ? -0.09 : 0.09) * (1 - w.move));
      out.y += 0.045 + lift * w.move + this.stepLift * 0.09 * Math.abs(Math.sin(this.time * 11 + i * 1.57));
      return lift * w.move;
    };
    const lifts = [foot(0, j[J.foL]), foot(1, j[J.foR])];
    // A blow is thrown off the back foot, with the other one stepping in.
    const lunge = step * (1 - 0.75 * w.move) * (1 - w.air) * (1 - w.slide);
    if (lunge > 0.001)
      for (const i of [0, 1] as const) {
        const ahead = (i === 0) === back > 0;
        j[i ? J.foR : J.foL]
          .addScaledVector(fwd, (ahead ? 0.3 : -0.2) * lunge)
          .addScaledVector(right, (i ? 0.06 : -0.06) * lunge);
      }

    // ---- pelvis
    const spring = this.squash.step(0, dt);
    const bob =
      -Math.cos(4 * Math.PI * (this.phase - stance / 2)) * lerp(0.012, 0.042, r) * w.move * (1 - w.air);
    let hipY = lerp(0.925, 0.85, r) + bob + Math.sin(this.time * 1.9) * 0.006 * (1 - w.move);
    hipY = lerp(hipY, 0.5, w.heal);
    hipY = lerp(hipY, 0.31 + bob, w.crouch);
    hipY = lerp(hipY, 0.3, w.slide);
    hipY += clamp(spring, -0.34, 0.1) * (1 - w.slide);
    const pelvis = j[J.pelvis].copy(pos);
    pelvis.y += hipY;
    pelvis.addScaledVector(this.dir, -0.1 * w.slide);
    pelvis.addScaledVector(fwd, 0.14 * lunge).addScaledVector(UP, -0.07 * lunge * (1 - w.crouch));

    // ---- legs in the air, sliding, kneeling
    if (w.air > 0.01) {
      const rise = clamp(p.vel.y / 7, -1, 1);
      const pose = (f: Vec, s: number, ahead: number, tuck: number) => {
        tmpC
          .copy(pelvis)
          .addScaledVector(hr, s * 0.1)
          .addScaledVector(this.dir, ahead * w.move + 0.05 * s);
        tmpC.y += -0.84 + tuck;
        f.lerp(tmpC, w.air);
      };
      pose(j[J.foL], -1, lerp(0.22, 0.36, (rise + 1) / 2), lerp(0.1, 0.42, (rise + 1) / 2));
      pose(j[J.foR], 1, lerp(-0.12, -0.42, (rise + 1) / 2), lerp(0.04, 0.22, (rise + 1) / 2));
    }
    if (w.slide > 0.01) {
      j[J.foL].lerp(
        tmpC
          .copy(pos)
          .addScaledVector(this.dir, 0.72)
          .addScaledVector(hr, -0.1)
          .setY(pos.y + 0.07),
        w.slide,
      );
      j[J.foR].lerp(
        tmpC
          .copy(pos)
          .addScaledVector(this.dir, 0.1)
          .addScaledVector(hr, 0.2)
          .setY(pos.y + 0.06),
        w.slide,
      );
    }
    if (w.heal > 0.01) {
      j[J.foL].lerp(
        tmpC
          .copy(pos)
          .addScaledVector(hf, 0.3)
          .addScaledVector(hr, -0.13)
          .setY(pos.y + 0.045),
        w.heal,
      );
      j[J.foR].lerp(
        tmpC
          .copy(pos)
          .addScaledVector(hf, -0.42)
          .addScaledVector(hr, 0.13)
          .setY(pos.y + 0.06),
        w.heal,
      );
    }

    // ---- spine: lean into speed and acceleration
    const ax = (vx - this.lastVel.x) / dt,
      az = (vz - this.lastVel.z) / dt;
    this.lastVel.set(vx, 0, vz);
    const lean = lerp(0.09, 0.3, w.sprint) * Math.min(1, speed / MOVE.run) * (1 - w.slide * 2.6);
    const lx = this.leanX.step(this.dir.x * lean + clamp(ax * 0.0035, -0.16, 0.16), dt);
    const lz = this.leanZ.step(this.dir.z * lean + clamp(az * 0.0035, -0.16, 0.16), dt);
    const spine = new V(lx, 1, lz)
      .addScaledVector(
        fwd,
        0.98 * w.crouch + 0.2 * w.heal * (1 - w.crouch) + 0.14 * w.dig + 0.1 * w.air - spring * 0.9,
      )
      .addScaledVector(this.dir, -0.62 * w.slide)
      .addScaledVector(fwd, 0.3 * hold)
      .addScaledVector(right, lerp(0.16, -0.2, across) * back * hold)
      .add(tmpC.set(this.flinchX.step(0, dt), 0, this.flinchZ.step(0, dt)))
      .normalize();
    const kick = this.kick.step(0, dt);
    const neck = j[J.neck]
      .copy(pelvis)
      .addScaledVector(spine, 0.53)
      .addScaledVector(fwd, -kick * 0.03);
    const look = new V(
      -Math.sin(p.yaw) * Math.cos(p.pitch),
      Math.sin(p.pitch),
      -Math.cos(p.yaw) * Math.cos(p.pitch),
    );
    j[J.head]
      .copy(neck)
      .addScaledVector(spine, 0.13)
      .addScaledVector(UP, 0.09 * (1 - 0.9 * Math.max(w.crouch, w.slide)))
      .addScaledVector(look, 0.045 + w.ads * 0.02);
    if (w.heal > 0.01) j[J.head].addScaledVector(fwd, 0.05 * w.heal).addScaledVector(UP, -0.03 * w.heal);

    // ---- shoulders counter-rotate against the hips when running flat out
    const swing = Math.cos(2 * Math.PI * this.phase) * w.move * (1 - w.air);
    const twist = swing * 0.3 * w.sprint * (1 - hold) + lerp(-0.8, 1, across) * back * hold;
    const sr = tmpC.copy(right).addScaledVector(fwd, twist).normalize().clone();
    j[J.shR].copy(neck).addScaledVector(spine, -0.05).addScaledVector(sr, 0.135);
    j[J.shL].copy(neck).addScaledVector(spine, -0.05).addScaledVector(sr, -0.135);
    j[J.hiL]
      .copy(pelvis)
      .addScaledVector(hr, -0.07)
      .addScaledVector(hf, -swing * 0.03);
    j[J.hiR]
      .copy(pelvis)
      .addScaledVector(hr, 0.07)
      .addScaledVector(hf, swing * 0.03);

    this.arms(p, { fwd, right, look, neck, pelvis, swing, kick, pos, hold, across, back }, dt);

    // ---- solve the limbs
    const knee = tmpC
        .copy(hf)
        .addScaledVector(UP, 0.15 + w.slide * 0.9)
        .clone(),
      knees = [-1, 1].map(s => knee.clone().addScaledVector(hr, s * 0.18 * (1 - r)));
    const elbow = new V(0, -1, 0).addScaledVector(fwd, -0.55);
    const elbows = [-1, 1].map(s => elbow.clone().addScaledVector(right, s * 0.6));
    if (move) this.bend(move, pos, this.dance.yaw, w.emote, knees, elbows);
    const mount = climb && climbAt(climb.kind, climb.t, climb, climb.mirror);
    if (climb && mount)
      this.bend(mount, pos, climb.yaw, w.mantle, knees, elbows, mount.armed, !!p.forge || p.smelt > 0);
    limb(j[J.hiL], j[J.foL], j[J.knL], LEG, knees[0]);
    limb(j[J.hiR], j[J.foR], j[J.knR], LEG, knees[1]);
    limb(j[J.shL], j[J.haL], j[J.elL], ARM, elbows[0]);
    limb(j[J.shR], j[J.haR], j[J.elR], ARM, elbows[1]);

    this.toes.forEach((toe, i) => {
      const f = j[i ? J.foR : J.foL],
        back = clamp(lifts[i] * 2.6, 0, 1) + w.air * 0.5;
      toe.position.copy(f);
      toe.rotation.set(
        -back * 0.9 * (1 - w.mantle) +
          w.slide * 0.8 -
          (move?.toes ?? 0) * w.emote -
          (mount?.toes ?? 0) * w.mantle,
        this.hipYaw + wrapAngle(this.dance.yaw - this.hipYaw) * (move ? w.emote : 0),
        0,
        'YXZ',
      );
    });
  }

  /** Follows the climb the player is in, and picks how to do it when one begins. */
  private climbing(p: Player, pos: Vec) {
    const m = p.mantle;
    if (m) {
      // A new one can begin while the last is still fading.
      if (!this.climb?.on || m.t < this.climb.t - 0.5) {
        const kind = climbFor(m.to.y - m.from.y, this.pace, this.climbed++);
        this.climb = {
          kind,
          mirror: this.climbed % 4 > 1,
          on: true,
          t: 0,
          yaw: Math.atan2(-m.dir.x, -m.dir.z),
          // A climb starts as the wall comes within reach, which at a run is a little further out.
          edge: new V(m.from.x, m.to.y, m.from.z).addScaledVector(
            tmpA.set(m.dir.x, 0, m.dir.z),
            m.speed > 3 ? 0.45 : 0.37,
          ),
          up: 0,
          past: 0,
        };
      }
      const c = this.climb!;
      c.t = m.t;
      c.up = Math.min(0, pos.y - c.edge.y);
      c.past = (pos.x - c.edge.x) * m.dir.x + (pos.z - c.edge.z) * m.dir.z;
    } else if (this.climb?.on) {
      const c = this.climb;
      c.on = false;
      c.t = 1;
      c.up = 0;
      // Run on with the foot that landed in front.
      if (c.kind === 'speed' || c.kind === 'kong' || c.kind === 'climb')
        this.phase = (c.kind === 'climb') !== (c.mirror && c.kind !== 'speed') ? 0.5 : 0;
      this.squash.v -= 1.5;
    }
    if (!m && this.w.mantle < 0.02) {
      this.climb = null;
      this.w.mantle = 0;
    }
    return this.climb;
  }

  /** Bends the whole body from what it would be doing towards an emote or a climb. */
  private bend(
    m: Move,
    pos: Vec,
    yaw: number,
    k: number,
    knees: Vec[],
    elbows: Vec[],
    armed = false,
    forging = false,
  ) {
    const j = this.joints;
    const ahead = new V(-Math.sin(yaw), 0, -Math.cos(yaw)),
      across = new V(-ahead.z, 0, ahead.x);
    const way = ([x, y, z]: Spot) =>
        new V().addScaledVector(across, x).addScaledVector(UP, y).addScaledVector(ahead, z),
      to = (i: number, v: Vec) => j[i].lerp(v, k);
    const pelvis = way(m.pelvis).add(pos),
      back = way([
        Math.sin(m.side),
        Math.cos(m.tip) * Math.cos(m.side),
        Math.sin(m.tip) * Math.cos(m.side),
      ]).normalize(),
      neck = pelvis.clone().addScaledVector(back, 0.53),
      wide = way([Math.cos(m.turn), -Math.sin(m.side), Math.sin(m.turn)]).normalize();
    to(J.pelvis, pelvis);
    to(J.neck, neck);
    to(
      J.head,
      neck
        .clone()
        .addScaledVector(back, 0.22)
        .add(way([0, m.nod[1], m.nod[0]])),
    );
    for (const [s, sh, hi, ha, fo] of [
      [-1, J.shL, J.hiL, J.haL, J.foL],
      [1, J.shR, J.hiR, J.haR, J.foR],
    ] as const) {
      const n = s < 0 ? 0 : 1;
      to(
        sh,
        neck
          .clone()
          .addScaledVector(back, -0.05)
          .addScaledVector(wide, s * 0.135),
      );
      to(hi, pelvis.clone().addScaledVector(across, s * 0.07));
      to(ha, way(m.hands[n]).add(pos));
      to(fo, way(m.feet[n]).add(pos));
      knees[n].lerp(way(m.knees[n]), k);
      elbows[n].lerp(way(m.elbows[n]), k);
    }
    if (forging) return;
    const gun = this.guns[this.shown].group;
    if (armed) {
      // Held clear in the right hand, pointing up and ahead.
      gun.position.copy(j[J.haR]);
      this.gunDir
        .lerp(ahead.clone().addScaledVector(across, 0.7).addScaledVector(UP, 0.3).normalize(), k)
        .normalize();
      gun.lookAt(tmpC.copy(gun.position).add(this.gunDir));
      return;
    }
    // The gun goes along: the pistol on the hip, long ones across the back.
    const long = this.shown !== 'pistol',
      behind = ahead.clone().multiplyScalar(-Math.cos(m.tip)).addScaledVector(UP, Math.sin(m.tip)),
      slot = long
        ? neck.clone().addScaledVector(behind, 0.1).addScaledVector(across, 0.12).addScaledVector(back, -0.06)
        : pelvis.clone().addScaledVector(across, 0.12);
    const points = back.clone().multiplyScalar(-1);
    if (long) points.addScaledVector(across, -0.5);
    gun.position.lerp(slot, k);
    gun.lookAt(
      points
        .normalize()
        .lerpVectors(this.gunDir, points, Math.min(1, k * 1.4))
        .add(gun.position),
    );
  }

  private arms(
    p: Player,
    c: {
      fwd: Vec;
      right: Vec;
      look: Vec;
      neck: Vec;
      pelvis: Vec;
      swing: number;
      kick: number;
      pos: Vec;
      hold: number;
      across: number;
      back: number;
    },
    dt: number,
  ) {
    const { fwd, right, look, neck, pelvis, swing, kick, pos, hold, across, back } = c;
    const w = this.w,
      j = this.joints;
    // Swap guns at the bottom of the draw so the change is never visible as a pop.
    if (p.weapon !== this.shown) {
      this.draw = Math.max(0, this.draw - dt * 11);
      if (this.draw === 0) this.shown = p.weapon;
    } else this.draw = Math.min(1, this.draw + dt * 6.5);
    const held = this.guns[this.shown],
      long = this.shown !== 'pistol';
    const up = smooth(this.draw),
      relaxed = clamp(w.sprint * (1 - w.aim), 0, 1);

    const dir = this.gunDir.copy(look);
    dir.addScaledVector(UP, kick * 0.16 - (1 - up) * 1.3);
    dir.lerp(
      tmpC.copy(fwd).multiplyScalar(0.45).addScaledVector(right, -0.75).addScaledVector(UP, -0.35),
      relaxed * (long ? 0.9 : 0.6),
    );
    dir.normalize();

    const grip = j[J.haR]
      .copy(neck)
      .addScaledVector(right, lerp(0.21, 0.07, w.ads))
      .addScaledVector(look, lerp(long ? 0.25 : 0.42, long ? 0.24 : 0.46, w.ads) - kick * 0.07)
      .addScaledVector(
        UP,
        lerp(-0.17, -0.02, w.ads) - (1 - up) * 0.2 + Math.sin(this.time * 1.9 + 0.6) * 0.004,
      );
    if (relaxed > 0.01) {
      if (long)
        tmpC
          .copy(neck)
          .addScaledVector(right, 0.17)
          .addScaledVector(fwd, 0.17 + swing * 0.05);
      else
        tmpC
          .copy(j[J.shR])
          .addScaledVector(right, 0.05)
          .addScaledVector(fwd, 0.12 - swing * 0.3);
      tmpC.y = neck.y - 0.36 + Math.abs(swing) * 0.05;
      grip.lerp(tmpC, relaxed);
    }
    const off = j[J.haL]
      .copy(grip)
      .addScaledVector(dir, held.fore)
      .addScaledVector(UP, -0.015)
      .addScaledVector(right, -0.02);
    if (!long && relaxed > 0.01) {
      tmpC
        .copy(j[J.shL])
        .addScaledVector(right, -0.05)
        .addScaledVector(fwd, 0.12 + swing * 0.3)
        .setY(neck.y - 0.34 + Math.abs(swing) * 0.05);
      off.lerp(tmpC, relaxed);
    }
    if (w.air > 0.01 && !long)
      off.lerp(
        tmpC.copy(j[J.shL]).addScaledVector(right, -0.34).addScaledVector(UP, -0.08),
        w.air * (1 - w.aim) * 0.8,
      );
    if (w.slide > 0.01)
      off.lerp(
        tmpC
          .copy(pelvis)
          .addScaledVector(this.dir, -0.25)
          .addScaledVector(right, -0.26)
          .setY(pos.y + 0.06),
        w.slide * (long ? 0 : 1),
      );
    if (w.dig > 0.01)
      off.lerp(
        tmpC
          .copy(j[J.shL])
          .addScaledVector(look, 0.52)
          .addScaledVector(UP, 0.02 + Math.sin(this.time * 38) * 0.012),
        w.dig,
      );
    if (w.heal > 0.01) {
      off.lerp(tmpC.copy(neck).lerp(pelvis, 0.42).addScaledVector(fwd, 0.1), w.heal);
      grip.lerp(tmpC.copy(j[J.shR]).addScaledVector(fwd, 0.2).addScaledVector(UP, -0.42), w.heal);
      dir.lerp(tmpC.copy(fwd).addScaledVector(UP, -1.2).normalize(), w.heal).normalize();
    }

    // A blow: the gun swings round the chest at arm's length, trailing the hand at first and whipping past it at the end.
    const trail = this.trail;
    trail.mesh.visible = this.blow < TRAIL && !p.mantle;
    if (hold > 0.001 || trail.mesh.visible) {
      const [from, to] = back > 0 ? FORE : BACK,
        a = lerp(from, to, across),
        // Ahead on the ring follows your aim a little, so a blow at someone below goes down to them.
        rise = clamp(look.y, -0.7, 0.7) * 0.7,
        ring = (out: Vec, t: number) =>
          out
            .copy(right)
            .multiplyScalar(Math.cos(TILT))
            .addScaledVector(UP, Math.sin(TILT))
            .multiplyScalar(Math.sin(t))
            .addScaledVector(fwd, Math.cos(t))
            .addScaledVector(UP, rise * Math.cos(t))
            .normalize();
      const reach = lerp(0.4, 0.54, Math.sin(Math.min(1, across * 1.3) * Math.PI * 0.5));
      grip.lerp(ring(tmpC, a).multiplyScalar(reach).add(neck).addScaledVector(UP, -0.12), hold);
      const whip = lerp(0.95, -0.35, across) * back;
      dir.lerp(ring(tmpC, a + whip), hold).normalize();
      if (long) off.lerp(tmpC.copy(grip).addScaledVector(dir, held.fore * 0.6), hold);
      else
        off.lerp(
          tmpC
            .copy(j[J.shL])
            .addScaledVector(right, back > 0 ? -0.3 : -0.12)
            .addScaledVector(fwd, back > 0 ? lerp(0.25, -0.22, across) : 0.2)
            .addScaledVector(UP, -0.2),
          hold * 0.95,
        );
      const t = clamp(this.blow / TRAIL, 0, 1);
      trail.mesh.position.copy(neck).addScaledVector(UP, -0.12);
      trail.mesh.rotation.set(Math.atan(rise), p.yaw, TILT, 'YXZ');
      trail.set.from.value = from;
      trail.set.to.value = to - 0.3 * back;
      trail.set.far.value = 0.56 + Math.min(0.62, held.length);
      trail.set.head.value = across;
      trail.set.tail.value = smooth(clamp((t - 0.16) / 0.84, 0, 1));
    }

    // Forging: both hands cup molten lead that draws out into the new gun.
    let gun = held;
    let size = up < 0.02 ? 0.02 : 1;
    this.orb.visible = !!p.forge || p.smelt > 0;
    if (this.orb.visible || w.forge > 0.02) {
      const t = p.forge ? clamp(p.forge.t / 1.6, 0, 1) : p.smelt ? clamp(p.smeltT / ALLOY.time, 0, 1) : 1;
      // An alloy goes into the chest, not into a gun.
      const at = tmpC
        .copy(neck)
        .addScaledVector(fwd, p.smelt ? 0.36 - 0.3 * smooth(clamp((t - 0.4) / 0.6, 0, 1)) : 0.36)
        .addScaledVector(UP, -0.24);
      if (p.smelt) size = 0.01;
      const spread = 0.09 + 0.05 * Math.sin(this.time * 9);
      grip.lerp(tmpB.copy(at).addScaledVector(right, spread), w.forge);
      off.lerp(tmpB.copy(at).addScaledVector(right, -spread), w.forge);
      this.orb.position.copy(at);
      this.orb.scale.setScalar(
        Math.max(
          0.01,
          (t < 0.2 ? t / 0.2 : 1 - smooth(clamp((t - 0.45) / 0.55, 0, 1))) *
            (1 + 0.08 * Math.sin(this.time * 24)),
        ),
      );
      if (p.forge) {
        gun = this.guns[p.forge.weapon];
        size = Math.max(0.01, smooth(clamp((t - 0.35) / 0.65, 0, 1)));
        dir.lerp(tmpB.copy(fwd).addScaledVector(right, -0.8).normalize(), w.forge).normalize();
      }
    }

    for (const g of Object.values(this.guns)) g.group.visible = g === gun;
    gun.group.scale.setScalar(size);
    gun.group.position.copy(grip);
    if (p.forge) gun.group.position.lerp(this.orb.position, 0.7);
    gun.group.lookAt(tmpC.copy(gun.group.position).add(dir));
    gun.setHeat(
      p.forge
        ? 1
        : Math.max(
            p.stoke > 0 ? 0.4 : 0,
            Math.max(0, 1 - p.sinceShot * 2.5) * (WEAPONS[this.shown].heat ? 0.06 : 0.25),
          ),
      WEAPONS[this.shown].heat ? p.heat : 0,
    );
    gun.setSlide(
      this.shown === 'sniper'
        ? 2 * clamp(1 - Math.abs(p.sinceShot - 0.6) / 0.22, 0, 1)
        : clamp(kick * 1.2, 0, 1),
      this.shown === 'shotgun' ? clamp(1 - Math.abs(p.sinceShot - 0.42) / 0.16, 0, 1) : 0,
    );
    if (gun === held && this.shown === 'shotgun')
      off.addScaledVector(dir, -0.1 * clamp(1 - Math.abs(p.sinceShot - 0.42) / 0.16, 0, 1));
    this.muzzle.copy(gun.group.position).addScaledVector(dir, gun.length);
  }

  // ---------------------------------------------------------------- ragdoll

  /**
   * One frame, up or down. `back`: they were out of sight until now, so where the body was means nothing. Whoever is dead
   * never stands, even when nobody saw them fall or word of it is still on its way.
   */
  show(p: Player, pos: Vec, boxes: Box[], dt: number, back: boolean) {
    if (back || (this.dead && p.alive)) this.reset();
    if (!p.alive && !this.dead) {
      this.update(p, pos, 1 / 60);
      this.die(this.joints[J.pelvis], new THREE.Vector3(), 0, 1 / 60);
    }
    if (this.dead) this.updateRagdoll(boxes, dt);
    else this.update(p, pos, dt);
  }

  /** Hand the current pose, and its momentum, to a point-mass body. */
  die(hit: Vec, dir: Vec, force: number, dt: number) {
    const step = 1 / 60,
      // Already on the way down: the blow comes on top of that.
      was = this.rag,
      k = was ? 1 : step / Math.max(dt, 1 / 240);
    const old = this.joints.map((q, i) => {
      const v = q
        .clone()
        .sub((was?.old ?? this.last)[i])
        .multiplyScalar(k);
      v.clampLength(0, 0.16);
      const near = Math.exp(-q.distanceToSquared(hit) * 5);
      v.addScaledVector(dir, force * step * (0.35 + near)).addScaledVector(
        UP,
        force * step * 0.22 * (0.5 + near),
      );
      return q.clone().sub(v);
    });
    const links =
      was?.links ??
      [...BONES, ...BRACES].map(([a, b]): [number, number, number] => [
        a,
        b,
        this.joints[a].distanceTo(this.joints[b]),
      ]);
    this.rag = { old, links, acc: 0 };
    for (const g of Object.values(this.guns)) g.group.visible = false;
    this.orb.visible = this.trail.mesh.visible = false;
  }

  updateRagdoll(boxes: Box[], dt: number) {
    const rag = this.rag;
    if (!rag) return;
    this.flash = Math.max(0, this.flash - dt * 9);
    this.shine();
    rag.acc = Math.min(rag.acc + dt, 0.1);
    while (rag.acc >= 1 / 60) {
      rag.acc -= 1 / 60;
      this.ragStep(rag, boxes);
    }
    this.toes.forEach((toe, i) => {
      toe.position.copy(this.joints[i ? J.foR : J.foL]);
      const shin = tmpA.subVectors(toe.position, this.joints[i ? J.knR : J.knL]).normalize();
      toe.quaternion.setFromUnitVectors(tmpB.set(0, -1, 0), shin);
    });
    this.draw_();
  }

  private ragStep(rag: NonNullable<Stickman['rag']>, boxes: Box[]) {
    const j = this.joints;
    j.forEach((q, i) => {
      const v = tmpA.subVectors(q, rag.old[i]).multiplyScalar(0.992);
      rag.old[i].copy(q);
      q.add(v);
      q.y -= 20 / 3600;
    });
    for (let n = 0; n < 10; n++) {
      for (const [a, b, l] of rag.links) {
        const d = tmpA.subVectors(j[b], j[a]),
          m = d.length() || 1e-5;
        d.multiplyScalar(((m - l) / m) * 0.5);
        j[a].add(d);
        j[b].sub(d);
      }
      // Knees and elbows never fold flat.
      for (const [a, b, min] of [
        [J.hiL, J.foL, 0.4],
        [J.hiR, J.foR, 0.4],
        [J.shL, J.haL, 0.22],
        [J.shR, J.haR, 0.22],
      ] as const) {
        const d = tmpA.subVectors(j[b], j[a]),
          m = d.length() || 1e-5;
        if (m < min) {
          d.multiplyScalar(((m - min) / m) * 0.5);
          j[a].add(d);
          j[b].sub(d);
        }
      }
    }
    j.forEach((q, i) => {
      const rad = i === 0 ? HEAD : TUBE + 0.01;
      for (const b of near(boxes, q.x, q.z)) {
        if (
          q.x < b.min.x - rad ||
          q.x > b.max.x + rad ||
          q.y < b.min.y - rad ||
          q.y > b.max.y + rad ||
          q.z < b.min.z - rad ||
          q.z > b.max.z + rad
        )
          continue;
        if (b.turn) {
          const t = b.turn,
            { u, w } = inTurn(t, q.x, q.z),
            du = t.hx + rad - Math.abs(u),
            dw = t.hz + rad - Math.abs(w),
            up = b.max.y + rad - q.y;
          if (du <= 0 || dw <= 0) continue;
          if (up < du && up < dw) q.y += up;
          else {
            const long = du < dw,
              by = long ? du * Math.sign(u) : dw * Math.sign(w);
            q.x += by * (long ? t.c : t.s);
            q.z += by * (long ? -t.s : t.c);
          }
          rag.old[i].lerp(q, 0.15);
          continue;
        }
        const out: ['x' | 'y' | 'z', number][] = [
          ['y', b.max.y + rad - q.y],
          ['x', b.max.x + rad - q.x],
          ['x', b.min.x - rad - q.x],
          ['z', b.max.z + rad - q.z],
          ['z', b.min.z - rad - q.z],
        ];
        out.sort((m, n) => Math.abs(m[1]) - Math.abs(n[1]));
        q[out[0][0]] += out[0][1];
        rag.old[i].lerp(q, out[0][0] === 'y' ? 0.22 : 0.1);
      }
    });
  }

  /** Alloys go where the body went. */
  private place(j: Vec[]) {
    const kit = this.kit;
    if (!kit) return;
    const up = tmpA.subVectors(j[J.neck], j[J.pelvis]).normalize(),
      side = tmpB.subVectors(j[J.shR], j[J.shL]);
    side.addScaledVector(up, -side.dot(up)).normalize();
    const back = tmpC.crossVectors(side, up);
    kit.trunk.quaternion.setFromRotationMatrix(FRAME.makeBasis(side, up, back));
    kit.trunk.position.copy(j[J.neck]);
    for (const { mesh, bone } of kit.wraps) {
      this.bones[bone].updateMatrix();
      mesh.matrix.copy(this.bones[bone].matrix);
    }
  }

  private draw_() {
    const j = this.joints;
    BONES.forEach(([a, b], i) => {
      const m = this.bones[i],
        d = tmpA.subVectors(j[b], j[a]),
        l = d.length() || 1e-4;
      m.position.copy(j[a]).addScaledVector(d, 0.5);
      m.quaternion.setFromUnitVectors(UP, d.multiplyScalar(1 / l));
      m.scale.set(this.slim, l, this.slim);
    });
    // Thinner when hurt, like the body bullets see. The head stays full size.
    this.balls.forEach((b, i) => {
      b.position.copy(j[i]);
      if (i !== J.head) b.scale.setScalar(this.slim);
    });
    for (const t of this.toes) t.scale.set(this.slim, this.slim, 1);
    this.bounds.center.copy(j[J.pelvis]);
    for (const { mesh, parts } of this.shapes) {
      parts.forEach((o, i) => {
        o.updateMatrix();
        mesh.setMatrixAt(i, o.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
    }
    this.place(j);
    for (const on of [this.band, this.hat, this.kit?.helm]) {
      if (!on) continue;
      on.position.copy(j[J.head]);
      on.quaternion.setFromUnitVectors(UP, tmpA.subVectors(j[J.head], j[J.neck]).normalize());
      const face = Math.atan2(-this.gunDir.x, -this.gunDir.z);
      // Dancing or climbing, the gun is put away and says nothing about where the head faces.
      const [yaw, k] = this.dance.emote
        ? [this.dance.yaw, this.w.emote]
        : [this.climb?.yaw ?? face, this.w.mantle];
      on.rotateY(face + wrapAngle(yaw - face) * Math.min(1, k * 2));
    }
  }
}
