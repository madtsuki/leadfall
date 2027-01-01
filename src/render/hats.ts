import * as THREE from 'three';
import { type Hat, HAT_WAYS, type HatColor, type HatWay } from '../hats';
import { CASTER, matte } from './surface';

export const DYES: Record<HatColor, number> = {
  ink: 0x2b2f38,
  cream: 0xf1e8d8,
  red: 0xa72905,
  blue: 0x0105db,
  green: 0x057705,
  purple: 0x6204a0,
  pink: 0xd0568f,
  yellow: 0xe0b020,
};

/** A hat for a head of radius `r` centred on the origin that looks along -z. */
export function buildHat(hat: Hat, color: HatColor, r: number, way: HatWay = 'front'): THREE.Group {
  const on = new THREE.Group(),
    out = new THREE.Group();
  on.add(out);
  out.rotation.y = (HAT_WAYS.indexOf(way) * Math.PI) / 2;
  const cloth = (c: number, more: THREE.MeshStandardMaterialParameters = {}) =>
    matte({ color: c, roughness: 0.85, side: THREE.DoubleSide, ...more });
  const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0, rz = 0) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.rotation.set(rx, 0, rz);
    mesh.layers.enable(CASTER);
    out.add(mesh);
    return mesh;
  };
  const dome = (k: number, cover = 0.5) =>
    new THREE.SphereGeometry(r * k, 28, 12, 0, Math.PI * 2, 0, Math.PI * cover);
  const roll = (k: number, thick: number) =>
    new THREE.TorusGeometry(r * k, thick, 10, 32).rotateX(Math.PI / 2);
  const dye = cloth(DYES[color]),
    trim = cloth(color === 'cream' ? DYES.ink : DYES.cream);

  if (hat === 'cap') {
    add(dome(1.07, 0.47), dye);
    // The peak: a flat half disc, stretched forward.
    const peak = new THREE.CylinderGeometry(r * 0.86, r * 0.86, 0.012, 24, 1, false, Math.PI / 2, Math.PI);
    add(peak, dye, 0, r * 0.14, -r * 0.62, -0.12).scale.set(1, 1, 1.15);
    add(new THREE.SphereGeometry(0.013, 10, 8), trim, 0, r * 1.08, 0);
  } else if (hat === 'beanie') {
    add(dome(1.09, 0.46), dye).scale.y = 1.12;
    add(roll(1.03, 0.026), trim, 0, r * 0.2);
    add(new THREE.SphereGeometry(0.036, 14, 10), trim, 0, r * 1.36);
  } else if (hat === 'hard') {
    const shell = cloth(DYES[color], { roughness: 0.4 });
    add(dome(1.14, 0.46), shell, 0, r * 0.06);
    add(new THREE.TorusGeometry(r * 1.13, 0.016, 8, 24, Math.PI).rotateY(Math.PI / 2), shell, 0, r * 0.08);
    add(new THREE.CylinderGeometry(r * 1.36, r * 1.4, 0.014, 32), shell, 0, r * 0.2, -r * 0.08);
  } else if (hat === 'bowler' || hat === 'clover') {
    const felt = hat === 'clover' ? cloth(0x0b7a33) : dye,
      ribbon = hat === 'clover' ? cloth(DYES.ink) : trim;
    add(dome(0.98, 0.5), felt, 0, r * 0.32).scale.y = 0.98;
    add(new THREE.CylinderGeometry(r * 1, r * 1.01, 0.034, 28, 1, true), ribbon, 0, r * 0.4);
    add(roll(1.24, 0.013), felt, 0, r * 0.35);
    add(new THREE.RingGeometry(r * 0.92, r * 1.25, 32).rotateX(-Math.PI / 2), felt, 0, r * 0.32);
    if (hat === 'clover') {
      const leaf = cloth(0x5fc46b);
      for (const [x, y] of [
        [-0.019, 0],
        [0.019, 0],
        [0, 0.03],
      ])
        add(new THREE.SphereGeometry(0.02, 10, 8), leaf, x, r * 0.42 + y, -r * 1.0).scale.z = 0.4;
    }
  } else if (hat === 'crown') {
    const gold = cloth(DYES[color], { roughness: 0.35, metalness: 0.25 });
    add(new THREE.CylinderGeometry(r * 0.92, r * 0.86, 0.06, 28, 1, true), gold, 0, r * 0.78);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const point = add(
        new THREE.ConeGeometry(r * 0.35, 0.062, 4).rotateY(Math.PI / 4).scale(1, 1, 0.22),
        gold,
        Math.sin(a) * r * 0.89,
        r * 0.78 + 0.056,
        -Math.cos(a) * r * 0.89,
      );
      point.rotation.y = -a;
    }
  } else if (hat === 'party') {
    const gold = cloth(DYES.yellow),
      wide = r * 0.62,
      tall = 0.17;
    add(new THREE.ConeGeometry(wide, tall, 28, 1, true), cloth(DYES.purple), 0, tall / 2);
    for (const k of [0.06, 0.36, 0.64]) add(roll((wide * (1 - k)) / r, 0.008), gold, 0, tall * k);
    add(new THREE.SphereGeometry(0.024, 12, 10), gold, 0, tall);
    for (const m of out.children) m.position.y += r * 0.78;
    // Worn a little to one side, all of a piece.
    const tilt = new THREE.Group();
    tilt.add(...out.children);
    tilt.rotation.z = -0.2;
    out.add(tilt);
  } else if (hat === 'bunny') {
    const fur = cloth(DYES.cream),
      inner = cloth(0xe9a9b8);
    add(new THREE.TorusGeometry(r * 1.05, 0.011, 8, 28, Math.PI), fur);
    for (const s of [-1, 1]) {
      add(
        new THREE.CapsuleGeometry(0.028, 0.09, 4, 12),
        fur,
        s * 0.06,
        r * 1.0 + 0.068,
        0,
        0,
        -s * 0.22,
      ).scale.z = 0.5;
      add(
        new THREE.CapsuleGeometry(0.015, 0.07, 4, 10),
        inner,
        s * 0.06,
        r * 1.0 + 0.068,
        -0.011,
        0,
        -s * 0.22,
      ).scale.z = 0.45;
    }
  } else if (hat === 'pumpkin') {
    // Deep squash orange, well away from the glow of hot lead.
    const skin = cloth(0xb5520f),
      stem = cloth(0x4d5a22);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2;
      add(dome(0.52, 0.62), skin, Math.sin(a) * r * 0.6, r * 0.42, Math.cos(a) * r * 0.6).scale.y = 1.25;
    }
    add(dome(0.7, 0.5), skin, 0, r * 0.62);
    add(new THREE.CylinderGeometry(0.011, 0.02, 0.06, 8), stem, 0, r * 1.1 + 0.035, 0, 0.25);
  } else if (hat === 'santa') {
    const red = cloth(0xb01c1c),
      white = cloth(DYES.cream);
    add(dome(1.05, 0.45), red);
    add(roll(1.0, 0.03), white, 0, r * 0.26);
    // The tip folds over to one side: a tube along a curve, narrowing to its end.
    const bend = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, r * 0.72, 0),
      new THREE.Vector3(0.012, r * 1.28, 0.012),
      new THREE.Vector3(0.075, r * 1.52, 0.03),
      new THREE.Vector3(0.14, r * 1.3, 0.045),
      new THREE.Vector3(0.165, r * 0.95, 0.05),
    ]);
    const tip = new THREE.TubeGeometry(bend, 24, 1, 16),
      pos = tip.attributes.position,
      v = new THREE.Vector3();
    for (let i = 0; i <= 24; i++) {
      const at = bend.getPointAt(i / 24),
        wide = r * (0.12 + 0.7 * (1 - i / 24) ** 1.3);
      for (let k = 0; k <= 16; k++) {
        const n = i * 17 + k;
        v.fromBufferAttribute(pos, n).sub(at).multiplyScalar(wide).add(at);
        pos.setXYZ(n, v.x, v.y, v.z);
      }
    }
    tip.computeVertexNormals();
    add(tip, red);
    add(new THREE.SphereGeometry(0.031, 14, 10), white, 0.167, r * 0.85, 0.05);
  }
  return on;
}

/** Small pictures of each hat for the menu, taken with the game's own renderer between two frames. */
export function hatPictures(
  renderer: THREE.WebGLRenderer,
  hats: readonly Hat[],
  color: HatColor,
  size: number,
  way: HatWay = 'front',
) {
  const scene = new THREE.Scene(),
    cam = new THREE.PerspectiveCamera(24, 1, 0.1, 5),
    r = 0.165;
  scene.background = new THREE.Color(0xeadfce);
  scene.add(new THREE.HemisphereLight(0xf3f1ec, 0xb39f86, 1.9));
  const sun = new THREE.DirectionalLight(0xffe8c8, 2.4);
  sun.position.set(-0.6, 1.2, -1.4);
  scene.add(sun);
  const ink = matte({ color: 0x1b1d22, roughness: 0.62 });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(r, 40, 28), ink));
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.3, 16), ink);
  neck.position.y = -0.28;
  scene.add(neck);
  cam.position.set(-0.75, 0.32, -1.35);
  cam.lookAt(0, 0.045, 0);
  const dpr = renderer.getPixelRatio(),
    px = Math.floor(size * dpr),
    before = renderer.getViewport(new THREE.Vector4());
  renderer.setViewport(0, 0, size, size);
  const paper = document.createElement('canvas');
  paper.width = paper.height = px;
  const pen = paper.getContext('2d')!;
  const out = hats.map(h => {
    const hat = buildHat(h, color, r, way);
    scene.add(hat);
    renderer.render(scene, cam);
    pen.drawImage(renderer.domElement, 0, renderer.domElement.height - px, px, px, 0, 0, px, px);
    hat.removeFromParent();
    free(hat);
    return paper.toDataURL();
  });
  renderer.setViewport(before);
  free(scene);
  return out;
}

export function free(o: THREE.Object3D) {
  o.traverse(m => {
    if (!(m instanceof THREE.Mesh)) return;
    m.geometry.dispose();
    for (const q of [m.material].flat()) q.dispose();
  });
}
