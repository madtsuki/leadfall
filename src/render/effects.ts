import * as THREE from 'three';
import type { V3 } from '../sim/math';
import { COLOR } from './palette';

const MAX = 700;
const dummy = new THREE.Object3D(),
  tint = new THREE.Color();

interface Mote {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  g: number;
  drag: number;
  size: number;
  grow: number;
  life: number;
  max: number;
  a: number;
  b: number;
}
interface Flyer {
  from: THREE.Vector3;
  mid: THREE.Vector3;
  to: () => THREE.Vector3;
  t: number;
  dur: number;
  size: number;
}

/** Cosmetic only. Ages by game time, so it pauses with the game and runs the same at any frame rate. */
export class Effects {
  readonly group = new THREE.Group();
  private motes: Mote[] = [];
  private flyers: Flyer[] = [];
  private hot: THREE.InstancedMesh;
  private dust: THREE.InstancedMesh;
  private tracers: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number }[] = [];
  private next = 0;
  private smacks: { group: THREE.Group; mats: THREE.MeshBasicMaterial[]; t: number }[] = [];
  private nextSmack = 0;
  private flash: THREE.Mesh;
  private flashMat: THREE.MeshBasicMaterial;
  readonly light = new THREE.PointLight(0xffa040, 0, 9, 1.8);
  private flashT = 0;
  /** How dark it is: dust doesn't shine, and shots light up more. */
  night = 0;

  constructor() {
    const pool = (m: THREE.Material) => {
      const mesh = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), m, MAX);
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.group.add(mesh);
      return mesh;
    };
    this.hot = pool(new THREE.MeshBasicMaterial());
    this.dust = pool(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }));
    const g = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true).rotateX(Math.PI / 2);
    for (let i = 0; i < 48; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffa24a, transparent: true, depthWrite: false });
      const mesh = new THREE.Mesh(g, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.tracers.push({ mesh, mat, t: 1 });
    }
    // Flat six-point star: a graphic muzzle flash to suit the drawn look.
    const shape = new THREE.Shape();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2,
        r = i % 2 ? 0.38 : 1;
      if (i) shape.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      else shape.moveTo(r, 0);
    }
    this.flashMat = new THREE.MeshBasicMaterial({
      color: 0xffd9a0,
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    });
    this.flash = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.flashMat);
    this.flash.visible = false;
    this.group.add(this.flash, this.light);
    // Where a blow lands: a jagged star, white inside an inked edge.
    const jag = (grow: number) => {
      const s = new THREE.Shape();
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2,
          r = (i % 2 ? 0.42 : i % 3 ? 0.78 : 1.05) + grow;
        if (i) s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        else s.moveTo(r, 0);
      }
      return new THREE.ShapeGeometry(s);
    };
    const edge = jag(0.13),
      core = jag(0);
    for (let i = 0; i < 6; i++) {
      const group = new THREE.Group(),
        mats = [0x1c1c22, 0xfffaf0].map(
          color => new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }),
        );
      group.add(new THREE.Mesh(edge, mats[0]), new THREE.Mesh(core, mats[1]));
      group.children[1].position.z = 0.01;
      group.children[1].renderOrder = 1;
      group.visible = false;
      this.group.add(group);
      this.smacks.push({ group, mats, t: 1 });
    }
  }

  clear() {
    this.motes = [];
    this.flyers = [];
    for (const s of this.smacks) {
      s.t = 1;
      s.group.visible = false;
    }
    this.tracers.forEach(t => {
      t.t = 1;
      t.mesh.visible = false;
    });
  }

  private mote(p: V3, v: V3, o: Partial<Mote> & { a: number }) {
    if (this.motes.length >= MAX) this.motes.shift();
    this.motes.push({
      x: p.x,
      y: p.y,
      z: p.z,
      vx: v.x,
      vy: v.y,
      vz: v.z,
      g: 0,
      drag: 0,
      size: 0.03,
      grow: 0,
      life: 0,
      max: 0.4,
      b: -1,
      ...o,
    });
  }

  tracer(from: V3, to: V3, width: number) {
    const t = this.tracers[this.next++ % this.tracers.length];
    const d = Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    if (d < 0.8) return;
    t.t = 0;
    t.mesh.visible = true;
    t.mesh.position.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    t.mesh.lookAt(to.x, to.y, to.z);
    t.mesh.scale.set(width, width, d);
  }

  /** A blow landing here, going this way. */
  smack(p: V3, dir: V3, camera: THREE.Camera) {
    const s = this.smacks[this.nextSmack++ % this.smacks.length];
    s.t = 0;
    s.group.position.set(p.x, p.y, p.z);
    s.group.quaternion.copy(camera.quaternion);
    s.group.rotateZ(Math.random() * 6);
    this.burst(p, dir, 0xfffaf0, 7, 4.5);
    for (let i = 0; i < 4; i++) this.puff(p, { x: dir.x * 1.6, y: 0.3, z: dir.z * 1.6 }, 0.06, 2);
  }

  muzzle(p: V3, dir: V3, size: number, camera: THREE.Camera) {
    this.flashT = 1;
    this.flash.position.set(p.x + dir.x * 0.08, p.y + dir.y * 0.08, p.z + dir.z * 0.08);
    this.flash.quaternion.copy(camera.quaternion);
    this.flash.rotateZ(Math.random() * 6);
    this.flash.scale.setScalar(size);
    this.light.position.copy(this.flash.position);
    this.light.intensity = size * 20 * (1 + this.night * 1.5);
    for (let i = 0; i < size * 14; i++) {
      const s = 4 + Math.random() * 7;
      this.mote(
        p,
        {
          x: dir.x * s + (Math.random() - 0.5) * 3,
          y: dir.y * s + (Math.random() - 0.5) * 3,
          z: dir.z * s + (Math.random() - 0.5) * 3,
        },
        { a: 0xffc070, b: 0xff5a10, size: 0.02, max: 0.12 + Math.random() * 0.1, g: 9 },
      );
    }
  }

  impact(p: V3, n: V3, lead: boolean) {
    for (let i = 0; i < (lead ? 6 : 4); i++) {
      const s = 1.5 + Math.random() * 3;
      this.mote(
        p,
        {
          x: n.x * s + (Math.random() - 0.5) * 3.4,
          y: n.y * s + Math.random() * 2,
          z: n.z * s + (Math.random() - 0.5) * 3.4,
        },
        {
          a: lead ? 0xffb050 : 0x8f8678,
          b: lead ? 0xc8400c : 0x8f8678,
          size: 0.022,
          max: 0.25 + Math.random() * 0.25,
          g: 14,
        },
      );
    }
    for (let i = 0; i < 3; i++)
      this.puff(
        p,
        { x: n.x * (0.5 + Math.random()), y: n.y * 0.6 + 0.3, z: n.z * (0.5 + Math.random()) },
        0.07,
      );
  }

  puff(p: V3, v: V3, size: number, spread = 0.6) {
    this.mote(
      p,
      {
        x: v.x + (Math.random() - 0.5) * spread,
        y: v.y + Math.random() * spread * 0.5,
        z: v.z + (Math.random() - 0.5) * spread,
      },
      { a: COLOR.dust, size, grow: size * 2, max: 0.35 + Math.random() * 0.3, drag: 3 },
    );
  }

  landing(p: V3, k: number) {
    for (let i = 0; i < 5 + k * 7; i++) {
      const a = Math.random() * 6.28,
        s = 1 + k * 2.4;
      this.puff(
        { x: p.x, y: p.y + 0.06, z: p.z },
        { x: Math.cos(a) * s, y: 0.2, z: Math.sin(a) * s },
        0.05 + k * 0.05,
        0.4,
      );
    }
  }

  burst(p: V3, dir: V3, color: number, count: number, speed: number) {
    for (let i = 0; i < count; i++) {
      const s = speed * (0.3 + Math.random());
      this.mote(
        p,
        {
          x: dir.x * s + (Math.random() - 0.5) * speed,
          y: dir.y * s + Math.random() * speed * 0.7,
          z: dir.z * s + (Math.random() - 0.5) * speed,
        },
        { a: color, size: 0.03 + Math.random() * 0.03, max: 0.35 + Math.random() * 0.45, g: 13 },
      );
    }
  }

  ember(p: V3, up = 1) {
    this.mote(
      { x: p.x + (Math.random() - 0.5) * 0.2, y: p.y, z: p.z + (Math.random() - 0.5) * 0.2 },
      { x: (Math.random() - 0.5) * 0.7, y: up * (0.6 + Math.random()), z: (Math.random() - 0.5) * 0.7 },
      { a: 0xffc070, b: 0xff5a10, size: 0.02 + Math.random() * 0.014, max: 0.4 + Math.random() * 0.4, g: -1 },
    );
  }

  /** A cold glint: silver, glass. */
  glint(p: V3, color: number, up = 0.4) {
    this.mote(
      {
        x: p.x + (Math.random() - 0.5) * 0.24,
        y: p.y + (Math.random() - 0.5) * 0.2,
        z: p.z + (Math.random() - 0.5) * 0.24,
      },
      { x: (Math.random() - 0.5) * 0.5, y: up * (0.4 + Math.random()), z: (Math.random() - 0.5) * 0.5 },
      { a: color, b: color, size: 0.016 + Math.random() * 0.014, max: 0.3 + Math.random() * 0.3, g: 0 },
    );
  }

  /** A bead of lead that arcs to wherever `to` is by the time it lands. */
  fly(from: V3, to: () => THREE.Vector3, size = 0.05) {
    const a = new THREE.Vector3(from.x, from.y, from.z),
      b = to();
    const mid = a.clone().lerp(b, 0.4);
    mid.y += 0.5 + Math.random() * 0.4;
    mid.x += (Math.random() - 0.5) * 0.7;
    mid.z += (Math.random() - 0.5) * 0.7;
    this.flyers.push({ from: a, mid, to, t: 0, dur: 0.24 + Math.random() * 0.08, size });
  }

  update(dt: number) {
    if (dt <= 0) return;
    let h = 0,
      d = 0;
    this.motes = this.motes.filter(m => (m.life += dt) < m.max);
    for (const m of this.motes) {
      m.vy -= m.g * dt;
      const k = Math.exp(-m.drag * dt);
      m.vx *= k;
      m.vy *= k;
      m.vz *= k;
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.z += m.vz * dt;
      if (m.y < 0.01 && m.g > 0) {
        m.y = 0.01;
        m.vy *= -0.3;
        m.vx *= 0.6;
        m.vz *= 0.6;
      }
      const t = m.life / m.max;
      dummy.position.set(m.x, m.y, m.z);
      dummy.scale.setScalar(m.grow ? (m.size + m.grow * t) * (1 - t * t) : m.size * (1 - t));
      dummy.updateMatrix();
      tint.setHex(m.a);
      if (m.b >= 0) tint.lerp(new THREE.Color(m.b), t);
      const mesh = m.grow ? this.dust : this.hot,
        i = m.grow ? d++ : h++;
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, tint);
    }
    this.flyers = this.flyers.filter(f => (f.t += dt / f.dur) < 1);
    for (const f of this.flyers) {
      if (h >= MAX) break;
      const t = f.t * f.t * 0.6 + f.t * 0.4,
        b = f.to(),
        i = 1 - t;
      dummy.position.set(
        i * i * f.from.x + 2 * i * t * f.mid.x + t * t * b.x,
        i * i * f.from.y + 2 * i * t * f.mid.y + t * t * b.y,
        i * i * f.from.z + 2 * i * t * f.mid.z + t * t * b.z,
      );
      dummy.scale.setScalar(f.size);
      dummy.updateMatrix();
      this.hot.setMatrixAt(h, dummy.matrix);
      this.hot.setColorAt(h++, tint.setHex(0xff9a3c));
    }
    for (const [m, c] of [
      [this.hot, h],
      [this.dust, d],
    ] as const) {
      m.count = c;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    for (const t of this.tracers) {
      if (t.t >= 1) continue;
      t.t += dt / 0.09;
      t.mesh.visible = t.t < 1;
      t.mat.opacity = Math.max(0, 1 - t.t) * 0.85;
    }
    for (const s of this.smacks) {
      if (s.t >= 1) continue;
      s.t += dt / 0.15;
      s.group.visible = s.t < 1;
      s.group.scale.setScalar(0.34 * (0.55 + 0.45 * Math.min(1, s.t * 4)));
      // Full for most of its life, then gone at once, like a drawn frame.
      for (const m of s.mats) m.opacity = Math.min(1, (1 - s.t) * 2.5);
    }
    this.flashT = Math.max(0, this.flashT - dt / 0.05);
    this.flash.visible = this.flashT > 0;
    this.flashMat.opacity = this.flashT;
    this.light.intensity *= Math.exp(-dt * (34 - 16 * this.night));
    (this.dust.material as THREE.MeshBasicMaterial).color.setScalar(1 - 0.7 * this.night);
  }
}
