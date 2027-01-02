import * as THREE from 'three';
import { type Build, tierOf } from '../sim/alloys';
import { CASTER, matte } from './surface';

/** A limb wrapped in silver: which bone, and how much of it. */
interface Wrap {
  mesh: THREE.Mesh;
  bone: number;
}
/** What somebody's alloys look like on them. Every piece means one thing, so a glance says what you are up against. */
export interface Kit {
  /** Worn on the back and chest. Stands at the neck, with the spine along Y and the chest towards -Z. */
  trunk: THREE.Group;
  wraps: Wrap[];
  /** Only there while there is some shield left, and while the helmet is whole. */
  shield: THREE.Object3D | null;
  helm: THREE.Object3D | null;
  /** Glows brighter after a kill. */
  vent: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial | null;
  all: THREE.Object3D[];
}

/** Thighs, shins and forearms, in the order Quicksilver covers them: see BONES. */
const COVERED = [
  [11, 13],
  [10, 12],
  [5, 7],
];

export function buildKit(b: Build, tube: number, head: number): Kit {
  const trunk = new THREE.Group(),
    wraps: Wrap[] = [],
    steel = () => matte({ color: 0xaab2bd, roughness: 0.35, metalness: 0.6, emissive: 0x22262c });
  let shield: THREE.Object3D | null = null,
    helm: THREE.Object3D | null = null,
    vent: Kit['vent'] = null;
  const add = (
    to: THREE.Object3D,
    g: THREE.BufferGeometry,
    m: THREE.Material,
    at: [number, number, number],
    turn: [number, number, number] = [0, 0, 0],
  ) => {
    const o = new THREE.Mesh(g, m);
    o.position.set(...at);
    o.rotation.set(...turn);
    o.layers.enable(CASTER);
    to.add(o);
    return o;
  };

  const quick = tierOf(b, 'quicksilver');
  if (quick) {
    const silver = matte({ color: 0xe4eaf0, roughness: 0.12, metalness: 0.75, emissive: 0x59626c }),
      sleeve = new THREE.CylinderGeometry(tube * 1.28, tube * 1.14, 0.62, 12);
    for (const pair of COVERED.slice(0, quick))
      for (const bone of pair) {
        const mesh = new THREE.Mesh(sleeve, silver);
        mesh.layers.enable(CASTER);
        mesh.matrixAutoUpdate = false;
        wraps.push({ mesh, bone });
      }
  }

  const glass = tierOf(b, 'glass');
  if (glass) {
    const pane = matte({
      color: 0xa9e6ee,
      roughness: 0.05,
      metalness: 0,
      emissive: 0x2f6f7c,
      transparent: true,
      opacity: 0.72,
      flatShading: true,
    });
    pane.userData.base = 0.72;
    // Shards growing out of the right shoulder.
    for (let i = 0; i < glass; i++)
      add(
        trunk,
        new THREE.OctahedronGeometry(0.05).scale(0.75, 2.3 + i * 0.5, 0.75),
        pane,
        [0.15 + i * 0.035, 0.05 + (i === 1 ? 0.03 : 0), 0.035 - i * 0.035],
        [0.25 * (i - 1), 0, -0.35 - i * 0.28],
      );
  }

  const lode = tierOf(b, 'lodestone');
  if (lode) {
    // A horseshoe magnet on the left hip, bigger with every tier.
    const red = matte({ color: 0xc23a3a, roughness: 0.5, metalness: 0.1 }),
      tip = steel(),
      k = 0.8 + lode * 0.25,
      shoe = new THREE.Group();
    add(shoe, new THREE.TorusGeometry(0.06, 0.021, 8, 14, Math.PI), red, [0, 0, 0], [0, 0, Math.PI]);
    for (const s of [-1, 1]) {
      add(shoe, new THREE.CylinderGeometry(0.021, 0.021, 0.05, 8), red, [s * 0.06, 0.025, 0]);
      add(shoe, new THREE.CylinderGeometry(0.023, 0.023, 0.032, 8), tip, [s * 0.06, 0.065, 0]);
    }
    shoe.scale.setScalar(k);
    shoe.position.set(-0.13, -0.48, 0);
    shoe.rotation.set(0, Math.PI / 2, 0);
    trunk.add(shoe);
  }

  const plate = tierOf(b, 'plate');
  if (plate) {
    const metal = steel();
    for (const s of [-1, 1])
      add(
        trunk,
        new THREE.SphereGeometry(0.088, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2),
        metal,
        [s * 0.155, -0.065, 0],
        [0, 0, -s * 0.55],
      );
    // The breastplate is the shield itself.
    shield = new THREE.Group();
    const curve = (r: number, h: number, wide: number) =>
      new THREE.CylinderGeometry(r, r * 0.78, h, 12, 1, true, Math.PI - wide / 2, wide);
    const face = metal.clone();
    face.side = THREE.DoubleSide;
    add(shield, curve(0.135, 0.3, 2.7), face, [0, -0.2, 0.01]);
    if (plate > 1) add(shield, curve(0.135, 0.3, 2.3).rotateY(Math.PI), face, [0, -0.2, -0.01]);
    trunk.add(shield);
    if (plate > 2) {
      helm = new THREE.Group();
      add(
        helm,
        new THREE.SphereGeometry(head * 1.13, 18, 9, 0, Math.PI * 2, 0, Math.PI * 0.52),
        face,
        [0, 0.012, 0],
      );
      add(helm, new THREE.BoxGeometry(0.03, 0.06, head * 2.1), face, [0, head * 1.12, 0]);
    }
  }

  const fire = tierOf(b, 'furnace');
  if (fire) {
    // A little stove on the back, with a glowing grate for every tier.
    const iron = matte({ color: 0x2b2f38, roughness: 0.8, metalness: 0.3 });
    vent = matte({ color: 0xff8a2a, emissive: 0xff6a18, emissiveIntensity: 1 });
    add(trunk, new THREE.BoxGeometry(0.17, 0.25, 0.085), iron, [0, -0.2, 0.1]);
    add(trunk, new THREE.CylinderGeometry(0.02, 0.02, 0.13, 8), iron, [0.05, -0.03, 0.11]);
    for (let i = 0; i < fire; i++)
      add(trunk, new THREE.BoxGeometry(0.12, 0.034, 0.012), vent, [0, -0.28 + i * 0.07, 0.146]);
  }

  const mason = tierOf(b, 'mason');
  if (mason) {
    // Bricks on the belt behind.
    const brick = matte({ color: 0x7d8796, roughness: 0.75, metalness: 0.2 });
    for (let i = 0; i < mason; i++)
      add(trunk, new THREE.BoxGeometry(0.15, 0.052, 0.07), brick, [
        i === 1 ? 0.03 : -0.01,
        -0.53 + i * 0.058,
        0.085,
      ]);
  }
  const all = [trunk, ...wraps.map(w => w.mesh), ...(helm ? [helm] : [])];
  return { trunk, wraps, shield, helm, vent, all };
}
