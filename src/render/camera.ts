import * as THREE from 'three';
import { type Box, raycast } from '../sim/arena';
import { clamp, damp, dirFrom, lerp, type V3 } from '../sim/math';
import { WEAPONS } from '../sim/config';
import type { Player } from '../sim/world';

const V = THREE.Vector3;
/** The view the guns' own numbers were made for. */
const USUAL = 74;
const half = (deg: number) => Math.tan((deg * Math.PI) / 360);

/** Over-the-shoulder follow camera. */
export class Rig {
  /** The player's choice, in degrees from top to bottom. */
  view = USUAL;
  readonly camera = new THREE.PerspectiveCamera(USUAL, 1, 0.05, 420);
  shakeScale = 1;
  /** 0 to 1: how far into a scope the view is. */
  scoped = 0;
  /** View size from aiming alone, for mouse sensitivity. Speed effects must never change how the mouse feels. */
  aimFov = USUAL;
  private y = 0;
  private lift = 1.5;
  private side = 0.5;
  private back = 3;
  private fov = USUAL;
  private ads = 0;
  private trauma = 0;
  private time = 0;
  private dip = 0;
  private dipV = 0;
  private recoil = 0;
  private roll = 0;
  private fresh = true;
  /** Pixels at the left hidden by a menu: the menu view centres in what is left. */
  covered = 0;

  snap() {
    this.fresh = true;
    this.trauma = 0;
    this.recoil = 0;
  }
  /** Rolls the view a touch; it rights itself. */
  tip(r: number) {
    this.roll += r;
  }
  shake(t: number) {
    this.trauma = Math.min(1, this.trauma + t);
  }
  land(speed: number) {
    this.dipV -= Math.min(3, speed * 0.22);
  }
  kick(k: number) {
    this.recoil += k;
  }
  /** Visual kick that settles by itself; the lasting part of recoil moves the player's aim instead. */
  get pitchKick() {
    return this.recoil;
  }

  private clip(boxes: Box[], from: V3, dir: V3, want: number, pad: number) {
    const hit = raycast(boxes, from, dir, want + pad);
    return hit ? Math.max(0.05, hit.t - pad) : want;
  }

  follow(p: Player, pos: V3, yaw: number, pitch: number, boxes: Box[], dt: number) {
    this.time += dt;
    const k = this.fresh ? 1 : 0;
    // Smooth height only on the ground: stairs glide, jumps stay crisp.
    this.y =
      k || Math.abs(pos.y - this.y) > 1.5
        ? pos.y
        : damp(this.y, pos.y, p.grounded && !p.mantle ? 24 : 90, dt);
    this.lift = k
      ? 1.5
      : damp(this.lift, p.sliding ? 0.95 : p.height < 1.5 ? 1.34 : p.healing ? 1.2 : 1.52, 20, dt);
    const w = WEAPONS[p.weapon];
    // Scoped, the camera moves into the eye: no body in the way.
    const scoped = w.scope ? this.ads : 0;
    this.scoped = scoped;
    this.ads = damp(this.ads, p.ads ? 1 : 0, 28, dt);
    this.dipV += (-this.dip * 190 - this.dipV * 19) * Math.min(dt, 1 / 30);
    this.dip += this.dipV * Math.min(dt, 1 / 30);
    this.recoil = damp(this.recoil, 0, 13, dt);
    this.trauma = Math.max(0, this.trauma - dt * 1.9);

    const look = dirFrom(yaw, pitch + this.recoil),
      right = { x: Math.cos(yaw), y: 0, z: -Math.sin(yaw) };
    // Locked to the body sideways: any trailing here reads as input lag.
    const pivot = { x: pos.x, y: this.y + this.lift + this.dip * 0.5, z: pos.z };
    const wantSide = lerp(0.58, w.scope ? 0.16 : 0.46, this.ads);
    const side = this.clip(boxes, pivot, right, wantSide, 0.18);
    this.side = side < this.side ? side : damp(this.side, side, 9, dt);
    const shoulder = { x: pivot.x + right.x * this.side, y: pivot.y, z: pivot.z + right.z * this.side };
    // Pull in instantly so walls never cover the view; ease back out.
    const want =
      lerp(2.9, w.scope ? 0 : 1.45, this.ads) + (p.sprinting ? 0.25 : 0) + clamp(pitch, -1, 0) * -0.5;
    const back = this.clip(boxes, shoulder, { x: -look.x, y: -look.y, z: -look.z }, want, 0.2);
    this.back = back < this.back || k ? back : damp(this.back, back, 7, dt);

    const c = this.camera;
    c.position.set(
      shoulder.x - look.x * this.back,
      shoulder.y - look.y * this.back,
      shoulder.z - look.z * this.back,
    );
    const s = this.trauma * this.trauma * this.shakeScale,
      n = (f: number, o: number) =>
        Math.sin(this.time * f + o) * 0.6 + Math.sin(this.time * f * 1.7 + o * 2.3) * 0.4;
    c.position.y += n(41, 1) * s * 0.09;
    this.roll = damp(this.roll, p.sliding ? -0.03 : 0, 12, dt);
    c.rotation.set(
      pitch + this.recoil + n(37, 4) * s * 0.03,
      yaw + n(33, 7) * s * 0.03,
      this.roll * this.shakeScale + n(29, 2) * s * 0.05,
      'YXZ',
    );
    const fast = clamp((Math.hypot(p.vel.x, p.vel.z) - 6) / 5, 0, 1);
    // Aiming over the shoulder magnifies as much whatever the view. A scope always shows the same.
    const near = w.scope
      ? w.adsFov
      : (Math.atan((half(w.adsFov) * half(this.view)) / half(USUAL)) * 360) / Math.PI;
    this.aimFov = lerp(this.view, near, this.ads);
    this.setFov(lerp(this.view + fast * 6, near, this.ads), dt);
    this.fresh = false;
  }

  /** Slow circle around a point: the menu preview and the moments after you die. */
  orbit(at: V3, radius: number, height: number, speed: number, boxes: Box[], dt: number) {
    this.time += dt;
    const a = this.time * speed;
    const from = { x: at.x, y: at.y + 0.9, z: at.z },
      d = new V(Math.cos(a) * radius, height, Math.sin(a) * radius),
      l = d.length();
    d.multiplyScalar(1 / l);
    const r = this.clip(boxes, from, d, l, 0.25);
    const want = new V(from.x, from.y, from.z).addScaledVector(d, r);
    if (this.fresh) this.camera.position.copy(want);
    else this.camera.position.lerp(want, 1 - Math.exp(-3.5 * dt));
    this.camera.lookAt(at.x, at.y + 0.6, at.z);
    this.setFov(58, dt);
    this.fresh = false;
  }

  /** Stays put and watches: the last look at someone going down a hole. */
  watch(at: V3, dt: number) {
    this.camera.lookAt(at.x, at.y + 0.6, at.z);
    this.setFov(58, dt);
  }

  private setFov(f: number, dt: number) {
    this.fov = damp(this.fov, f, 30, dt);
    this.camera.fov = this.fov;
    if (this.covered)
      this.camera.setViewOffset(innerWidth, innerHeight, -this.covered / 2, 0, innerWidth, innerHeight);
    else if (this.camera.view) this.camera.clearViewOffset();
    this.camera.updateProjectionMatrix();
  }

  /** How much bigger things look because of aiming, for the mouse. 1 when not aiming, whatever the view. */
  get zoom() {
    return half(this.aimFov) / half(this.view);
  }
  /** 0 when the camera is inside the player's back, 1 at normal distance. */
  get clearance() {
    return clamp((this.back - 0.55) / 0.5, 0, 1);
  }
}
