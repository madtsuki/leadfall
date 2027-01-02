import * as THREE from 'three';
import { clamp, lerp } from '../sim/math';
import { COLOR, dark } from './palette';
import { GROUND, SKY, SUN, TOWARDS_SUN } from './surface';

const hex = (c: number) => new THREE.Color(c),
  rad = Math.PI / 180;
/** Where the sun goes down, and where the moon stands, as directions along the ground. */
const WEST = Math.atan2(21, 33),
  MOON = WEST + 2.3;
const NOON = Math.asin(TOWARDS_SUN.y);
/** How far the sun moves before shadows follow: too little to see, so they aren't drawn again every frame. */
const STEP = 0.15 * rad;

const LIGHT = {
  day: {
    sun: hex(0xffe8c8).multiplyScalar(2.5),
    sky: hex(0xf3f1ec).multiplyScalar(1.75),
    ground: hex(0xb39f86).multiplyScalar(1.75),
  },
  low: {
    sun: hex(0xff8a42).multiplyScalar(2.9),
    sky: hex(0xb9a3b4).multiplyScalar(1.35),
    ground: hex(0x9a7264).multiplyScalar(1.2),
  },
  night: {
    sun: hex(0x8fabe8).multiplyScalar(0.75),
    sky: hex(0x6d80b4).multiplyScalar(0.78),
    ground: hex(0x3d4560).multiplyScalar(0.7),
  },
};
const AIR = {
  light: { low: [0xe9a06c, 0x7d83a6], night: [0x141a29, 0x080b14], mist: [0x1a1e2a, 0x474f63] },
  dark: { low: [0x53352c, 0x15161f], night: [0x0c0f17, 0x06070b], mist: [0x11141d, 0x323848] },
};

/** The light and the air at an hour of the match. By day it is just the colors in use. */
export class Hour {
  /** At the horizon, and overhead. */
  readonly low = new THREE.Color();
  readonly high = new THREE.Color();
  readonly mist = new THREE.Color();
  readonly mistLit = new THREE.Color();
  /** 0 by day to 1 in the dark. */
  night = 0;
  /** How much of a sun there is in the sky, and of a moon. */
  sun = 1;
  moon = 0;
  private height = NOON;
  private other = new THREE.Color();

  /** `h` is how far the match has got and `night` how dark it is. True if shadows fall another way now. */
  set(h: number, night: number) {
    this.night = night;
    const air = dark ? AIR.dark : AIR.light,
      up = lerp(NOON, -2 * rad, clamp(h / 0.66, 0, 1)),
      // Warm from the moment shadows get long.
      warm = clamp((26 * rad - up) / (20 * rad), 0, 1),
      late = clamp((night - 0.45) / 0.55, 0, 1);
    this.sun = clamp((up - 1 * rad) / (8 * rad), 0, 1);
    this.moon = this.sun ? 0 : clamp((night - 0.72) / 0.28, 0, 1);
    SUN.copy(LIGHT.day.sun).lerp(LIGHT.low.sun, warm).multiplyScalar(this.sun);
    if (!this.sun) SUN.copy(LIGHT.night.sun).multiplyScalar(this.moon);
    SKY.copy(LIGHT.day.sky).lerp(LIGHT.low.sky, warm).lerp(LIGHT.night.sky, late);
    GROUND.copy(LIGHT.day.ground).lerp(LIGHT.low.ground, warm).lerp(LIGHT.night.ground, late);
    // The dark theme's map is dim as it is.
    const more = dark ? 1 + 0.5 * warm + 1.1 * late : 1;
    for (const c of [SUN, SKY, GROUND]) c.multiplyScalar(more / Math.PI);
    const mix = (to: THREE.Color, from: number, low: number, end: number) =>
      to.setHex(from).lerp(this.other.setHex(low), warm).lerp(this.other.setHex(end), late);
    mix(this.low, COLOR.sky, air.low[0], air.night[0]);
    mix(this.high, COLOR.zenith, air.low[1], air.night[1]);
    this.mist.setHex(COLOR.mist).lerp(this.other.setHex(air.mist[0]), night);
    this.mistLit.setHex(COLOR.mistLit).lerp(this.other.setHex(air.low[0]), warm * 0.4);
    this.mistLit.lerp(this.other.setHex(air.mist[1]), night);
    // Never flat along the ground, where shadows have no end.
    const height = this.sun ? Math.max(up, 7 * rad) : 42 * rad,
      way = this.sun ? WEST : MOON;
    if (Math.abs(height - this.height) < STEP && !(height === NOON && this.height !== NOON)) return false;
    this.height = height;
    TOWARDS_SUN.set(Math.cos(way) * Math.cos(height), Math.sin(height), Math.sin(way) * Math.cos(height));
    return true;
  }
}
