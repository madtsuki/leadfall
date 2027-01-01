import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { WeaponId } from '../sim/config';
import { CASTER, matte } from './surface';

export interface Gun {
  group: THREE.Group;
  length: number; // grip to muzzle
  fore: number; // grip to support hand
  /** Glow of the whole gun, and of the barrel alone. */
  setHeat(whole: number, barrel: number): void;
  setSlide(bolt: number, pump: number): void;
}

/** Guns point down +Z so Object3D.lookAt aims them. Origin is the grip. */
export function buildGun(id: WeaponId): Gun {
  const group = new THREE.Group();
  const lead = matte({
    color: 0x59616e,
    roughness: 0.42,
    metalness: 0.55,
    emissive: 0xff5a10,
    emissiveIntensity: 0,
  });
  const dark = matte({
    color: 0x2b2f38,
    roughness: 0.7,
    metalness: 0.3,
    emissive: 0xff5a10,
    emissiveIntensity: 0,
  });
  const barrel = dark.clone();
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    mesh.layers.enable(CASTER);
    group.add(mesh);
    return mesh;
  };
  const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
  const tube = (r: number, l: number) => new THREE.CylinderGeometry(r, r, l, 12).rotateX(Math.PI / 2);
  let bolt: THREE.Mesh,
    pump: THREE.Mesh | null = null,
    length: number,
    fore: number;
  if (id === 'pistol') {
    add(box(0.036, 0.12, 0.05), dark, 0, -0.02, 0, 0.18);
    add(box(0.034, 0.03, 0.2), dark, 0, 0.045, 0.07);
    bolt = add(box(0.042, 0.042, 0.22), lead, 0, 0.078, 0.07);
    length = 0.2;
    fore = 0.015;
  } else if (id === 'smg') {
    add(box(0.038, 0.12, 0.05), dark, 0, -0.02, 0, 0.2);
    add(box(0.055, 0.075, 0.32), lead, 0, 0.065, 0.1);
    add(box(0.034, 0.2, 0.05), dark, 0, -0.05, 0.15, -0.12);
    add(tube(0.016, 0.16), barrel, 0, 0.07, 0.33);
    add(box(0.03, 0.03, 0.2), dark, 0, 0.06, -0.15);
    add(box(0.034, 0.1, 0.025), dark, 0, 0.03, -0.25);
    bolt = add(box(0.062, 0.018, 0.05), dark, 0, 0.085, 0.14);
    length = 0.42;
    fore = 0.24;
  } else if (id === 'sniper') {
    add(box(0.038, 0.12, 0.05), dark, 0, -0.01, 0, 0.35);
    add(box(0.046, 0.07, 0.34), dark, 0, 0.045, 0.12);
    add(tube(0.017, 0.62), lead, 0, 0.07, 0.58);
    add(tube(0.027, 0.09), dark, 0, 0.07, 0.9);
    add(box(0.04, 0.085, 0.26), dark, 0, 0.005, -0.17, -0.12);
    add(tube(0.024, 0.24), dark, 0, 0.135, 0.1);
    add(tube(0.033, 0.06), lead, 0, 0.135, 0.23);
    add(box(0.016, 0.04, 0.03), dark, 0, 0.1, 0.1);
    bolt = add(box(0.075, 0.018, 0.022), lead, 0.03, 0.07, 0.03);
    length = 0.95;
    fore = 0.33;
  } else {
    add(box(0.04, 0.12, 0.055), dark, 0, -0.01, 0, 0.35);
    add(box(0.052, 0.08, 0.22), lead, 0, 0.06, 0.08);
    add(tube(0.024, 0.5), lead, 0, 0.082, 0.42);
    add(tube(0.018, 0.42), dark, 0, 0.038, 0.38);
    add(box(0.042, 0.08, 0.24), dark, 0, 0.02, -0.15, -0.16);
    pump = add(tube(0.034, 0.16), dark, 0, 0.038, 0.36);
    bolt = add(box(0.056, 0.02, 0.06), dark, 0, 0.08, 0.08);
    length = 0.68;
    fore = 0.36;
  }
  // Everything that doesn't slide becomes one mesh per material.
  for (const m of [lead, dark]) {
    const still = (group.children as THREE.Mesh[]).filter(o => o.material === m && o !== bolt && o !== pump);
    if (still.length < 2) continue;
    const whole = new THREE.Mesh(
      mergeGeometries(
        still.map(o => {
          o.updateMatrix();
          return o.geometry.applyMatrix4(o.matrix);
        }),
      ),
      m,
    );
    whole.layers.enable(CASTER);
    group.remove(...still);
    group.add(whole);
  }
  const bz = bolt.position.z,
    pz = pump?.position.z ?? 0;
  return {
    group,
    length,
    fore,
    setHeat(h, b) {
      barrel.emissiveIntensity = Math.max(h * 1.1, b * b * 2.4);
      lead.emissiveIntensity = h * 1.6;
      dark.emissiveIntensity = h * 1.1;
    },
    setSlide(b, p) {
      bolt.position.z = bz - b * 0.05;
      if (pump) pump.position.z = pz - p * 0.1;
    },
  };
}
