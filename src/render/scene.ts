import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type Arena, type Box, isDeep } from '../sim/arena';
import { FLAG, LEAD, NIGHT, TILE, ZONE } from '../sim/config';
import { clamp, lerp, type V3 } from '../sim/math';
import type { World } from '../sim/world';
import { Hour } from './hour';
import { Mist } from './mist';
import { COLOR, dark } from './palette';
import { CASTER, GROUND, LAMPS, matte, molten, SKY, SUN, Sunlight, TOWARDS_SUN } from './surface';

const HOT = new THREE.Color(0xffa040),
  COLD = new THREE.Color(0x565e6b);
const dummy = new THREE.Object3D(),
  tint = new THREE.Color(),
  Z = new THREE.Vector3(0, 0, 1),
  n = new THREE.Vector3();

/** Side of the squares a map is cut into, so what is behind you isn't drawn and near things are drawn first. */
const CHUNK = 14;

/** A shape in one colour, without the faces nobody can ever see. */
function painted(g: THREE.BufferGeometry, color: number) {
  const c = new THREE.Color(color),
    n = g.attributes.position.count,
    a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  g.deleteAttribute('uv');
  return g;
}
const solid = (b: Box) =>
  b.turn
    ? new THREE.BoxGeometry(b.turn.hx * 2, b.max.y - b.min.y, b.turn.hz * 2)
        .rotateY(Math.atan2(b.turn.s, b.turn.c))
        .translate(b.turn.x, (b.min.y + b.max.y) / 2, b.turn.z)
    : new THREE.BoxGeometry(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z).translate(
        (b.min.x + b.max.x) / 2,
        (b.min.y + b.max.y) / 2,
        (b.min.z + b.max.z) / 2,
      );
/** Faces of a box come six numbers each, in the order +x -x +y -y +z -z. */
function keepFaces(g: THREE.BufferGeometry, faces: number[]) {
  const all = Array.from(g.index!.array);
  g.setIndex(faces.flatMap(f => all.slice(f * 6, f * 6 + 6)));
  g.clearGroups();
  return g;
}

/** Floor that can be shot away: one draw for all of it, and one for the lines between. */
export class Floor {
  readonly mesh: THREE.InstancedMesh;
  readonly edges: THREE.LineSegments;
  /** How high the ground is. */
  readonly top: number;
  private hurt: THREE.InstancedBufferAttribute;
  private lines: Float32Array;
  private shown: Uint8Array | null = null;

  constructor(
    private tiles: Box[],
    material: THREE.Material,
    line: THREE.Material,
    /** Loose pieces on an ordinary map: they have to look breakable at a glance. */
    private patches = false,
  ) {
    const cube = painted(new THREE.BoxGeometry(1, 1, 1), 0xffffff),
      count = tiles.length;
    this.hurt = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
    cube.setAttribute('hurt', this.hurt);
    this.mesh = new THREE.InstancedMesh(cube, material, count);
    this.mesh.frustumCulled = false;
    const top = (this.top = Math.max(...tiles.filter(b => b.on === undefined).map(b => b.max.y))),
      shapes = tiles.map(b => new THREE.EdgesGeometry(solid(b))),
      each = shapes[0].attributes.position.array.length;
    this.lines = new Float32Array(each * count);
    tiles.forEach((b, i) => {
      this.lines.set(shapes[i].attributes.position.array, each * i);
      shapes[i].dispose();
      this.mesh.setColorAt(
        i,
        // Each layer a shade darker, so you can tell how deep you are.
        patches
          ? tint.setHex(COLOR.patch)
          : b.on !== undefined
            ? tint.setHex(COLOR.block)
            : b.max.y === top
              ? tint.setHex(COLOR.floor)
              : tint.setHex(COLOR.platform).multiplyScalar(1 - 0.035 * (top - b.max.y)),
      );
    });
    this.edges = new THREE.LineSegments(
      new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.lines.slice(), 3)),
      line,
    );
    this.edges.frustumCulled = false;
  }
  /** Brings the picture up to date. True if a tile came or went. */
  show(hp: Uint8Array) {
    if (hp === this.shown) return false;
    const at = this.edges.geometry.attributes.position as THREE.BufferAttribute,
      each = this.lines.length / this.tiles.length;
    let moved = false;
    this.tiles.forEach((b, i) => {
      const was = this.shown?.[i];
      if (was === hp[i]) return;
      this.hurt.setX(i, Math.max(this.patches ? 0.35 : 0, 1 - hp[i] / TILE.hp));
      if (was !== undefined && !was === !hp[i]) return;
      moved = true;
      const there = hp[i] ? 1 : 0;
      dummy.rotation.set(0, 0, 0);
      dummy.position.set((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, (b.min.z + b.max.z) / 2);
      dummy.scale.set((b.max.x - b.min.x) * there, (b.max.y - b.min.y) * there, (b.max.z - b.min.z) * there);
      dummy.updateMatrix();
      this.mesh.setMatrixAt(i, dummy.matrix);
      // After the first time only what moved is sent to the card.
      if (this.shown) {
        this.mesh.instanceMatrix.addUpdateRange(i * 16, 16);
        at.addUpdateRange(i * each, each);
      }
      for (let k = i * each; k < (i + 1) * each; k++) at.array[k] = there ? this.lines[k] : 0;
    });
    this.hurt.needsUpdate = true;
    if (moved) this.mesh.instanceMatrix.needsUpdate = at.needsUpdate = true;
    this.shown = hp;
    return moved;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.edges.geometry.dispose();
  }
}

const CLOTH = { long: 1.15, tall: 0.72, top: 2.5 };
/** One team's flag: a ring and a foot that stay, and a pole with cloth on it that goes wherever the flag does. */
export interface Banner {
  home: V3;
  at: V3;
  color: number;
  how: 'home' | 'out' | 'down';
  yaw: number; // of whoever carries it
  show: boolean;
}
class Standard {
  readonly stand = new THREE.Group();
  readonly pole = new THREE.Group();
  private cloth: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
  private color: THREE.MeshBasicMaterial;

  constructor() {
    const metal = matte({ color: COLOR.line, roughness: 0.6, metalness: 0.3 });
    this.color = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false });
    this.stand.add(
      new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.42, 0.1, 20).translate(0, 0.05, 0), metal),
      new THREE.Mesh(
        new THREE.RingGeometry(FLAG.reach - 0.12, FLAG.reach, 56).rotateX(-Math.PI / 2),
        this.color,
      ),
    );
    this.stand.children[1].position.y = 0.025;
    const stick = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, CLOTH.top + 0.08, 8).translate(0, CLOTH.top / 2 + 0.04, 0),
      metal,
    );
    this.cloth = new THREE.Mesh(
      new THREE.PlaneGeometry(CLOTH.long, CLOTH.tall, 10, 3).translate(
        CLOTH.long / 2,
        CLOTH.top - CLOTH.tall / 2,
        0,
      ),
      matte({ side: THREE.DoubleSide, roughness: 0.9 }) as THREE.MeshStandardMaterial,
    );
    this.cloth.frustumCulled = false;
    for (const m of [stick, this.cloth]) m.layers.enable(CASTER);
    this.pole.add(stick, this.cloth);
  }
  set(b: Banner, t: number) {
    this.stand.position.set(b.home.x, b.home.y, b.home.z);
    this.stand.visible = true;
    this.pole.visible = b.show;
    this.color.color.setHex(b.color);
    this.color.opacity = b.how === 'home' ? 0.85 : 0.4;
    this.cloth.material.color.setHex(b.color);
    this.pole.rotation.set(0, 0, 0, 'YXZ');
    this.pole.scale.setScalar(b.how === 'out' ? 0.58 : 1);
    this.cloth.rotation.y = b.how === 'out' ? -2.1 : 0;
    this.pole.position.set(b.at.x, b.at.y, b.at.z);
    if (b.how === 'out') {
      // Smaller on a back, so it hides neither the carrier nor what they are looking at: leaning out over the left
      // shoulder with the cloth streaming behind.
      this.pole.position.x += Math.sin(b.yaw) * 0.24;
      this.pole.position.z += Math.cos(b.yaw) * 0.24;
      this.pole.position.y += 0.75;
      this.pole.rotation.set(0.12, b.yaw, 0.3);
    } else if (b.how === 'down') this.pole.rotation.set(0, 1, -0.5);
    const p = this.cloth.geometry.attributes.position,
      fast = b.how === 'out' ? 9 : 3.2;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) / CLOTH.long;
      p.setZ(i, Math.sin(x * 5.5 - t * fast) * 0.11 * x);
    }
    p.needsUpdate = true;
    this.cloth.geometry.computeVertexNormals();
  }
}

export class Stage {
  readonly scene = new THREE.Scene();
  private slugs: THREE.InstancedMesh;
  private globs: THREE.InstancedMesh;
  private ingots: THREE.InstancedMesh;
  private rings: THREE.InstancedMesh;
  private walls = new Map<
    number,
    { group: THREE.Group; mat: ReturnType<typeof matte>; hp: number; shake: number; shade: THREE.Mesh }
  >();
  readonly light: Sunlight;
  /** The fog of war. */
  readonly mist = new Mist();
  private ghost = new THREE.Group();
  /** A ring for each spot to hold. Made as they are needed, and kept. */
  private points: THREE.Group[] = [];
  private floor: Floor | null = null;
  private melt = molten();
  private standards: Standard[] = [];
  private world = new THREE.Group();
  private arena: Arena | null = null;
  private sky: THREE.ShaderMaterial;
  private fog: THREE.Fog;
  private sun = new THREE.DirectionalLight();
  private ambient = new THREE.HemisphereLight();
  /** The nearest of what gives light at night, for people to stand in. The map has its own. */
  private glows = [0, 1].map(() => new THREE.PointLight(0xff8a3c, 0, 6.5, 1.6));
  private hour = new Hour();
  private was = -1;
  private lines = new THREE.LineBasicMaterial({ color: COLOR.line, transparent: true, opacity: 0.42 });

  constructor() {
    const s = this.scene;
    this.fog = s.fog = new THREE.Fog(COLOR.sky, 34, 105);
    this.light = new Sunlight(this.fog, this.mist.uniforms);
    this.sky = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        a: { value: new THREE.Color(COLOR.sky) },
        b: { value: new THREE.Color(COLOR.zenith) },
        glare: { value: 1 },
        moon: { value: 0 },
        towardsSun: { value: TOWARDS_SUN },
      },
      vertexShader:
        'varying vec3 d; void main(){ d = normalize(position); gl_Position = (projectionMatrix * modelViewMatrix * vec4(position, 1.0)).xyww; }',
      fragmentShader: `uniform vec3 a, b, towardsSun; uniform float glare, moon; varying vec3 d;
          void main(){
            vec3 v = normalize(d);
            float sun = max(dot(v, towardsSun), 0.0);
            vec3 c = mix(a, b, smoothstep(0.02, 0.75, v.y)) + vec3(1.0, 0.86, 0.62) * (pow(sun, 420.0) * 0.9 + pow(sun, 9.0) * 0.12) * glare;
            if (moon > 0.0) {
              c += vec3(0.72, 0.8, 1.0) * moon * (smoothstep(0.9993, 0.9995, sun) * 0.75 + pow(sun, 60.0) * 0.06);
              // One star at most in each cell of a grid thrown over the sky.
              vec3 g = v * 46.0, cell = floor(g);
              vec3 r = fract(sin(vec3(dot(cell, vec3(12.99, 78.23, 37.72)), dot(cell, vec3(39.35, 11.14, 83.16)), dot(cell, vec3(73.16, 52.24, 9.15)))) * 43758.55);
              float far = length(g - cell - 0.2 - r * 0.6);
              c += moon * smoothstep(0.1, 0.03, far) * step(0.8, r.x) * (0.2 + 0.6 * r.y) * smoothstep(0.08, 0.4, v.y);
            }
            gl_FragColor = vec4(c, 1.0);
            #include <colorspace_fragment>
          }`,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(200, 24, 16), this.sky);
    // Last, at the far plane, so only pixels nothing else covered are worked out.
    sky.renderOrder = 10;
    s.add(sky);
    s.add(this.ambient, this.sun, ...this.glows);

    s.add(this.world);

    this.slugs = this.pool(
      new THREE.SphereGeometry(0.045, 8, 6),
      new THREE.MeshBasicMaterial(),
      LEAD.maxSlugs,
    );
    this.globs = this.pool(
      new THREE.IcosahedronGeometry(0.11, 1),
      matte({ roughness: 0.35, metalness: 0.5 }),
      200,
    );
    const bar = new THREE.CylinderGeometry(0.1, 0.15, 0.46, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI / 2);
    this.ingots = this.pool(
      bar,
      matte({
        color: COLOR.lead,
        roughness: 0.35,
        metalness: 0.6,
        flatShading: true,
        emissive: 0xff6a1c,
        emissiveIntensity: 0,
      }),
      180,
    );
    this.ingots.layers.enable(CASTER);
    this.rings = this.pool(
      new THREE.RingGeometry(0.62, 0.68, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: COLOR.hot, transparent: true, opacity: 0.75 }),
      60,
    );
    const slab = new THREE.BoxGeometry(2.4, LEAD.wallHeight, 0.32).translate(0, LEAD.wallHeight / 2, 0);
    this.ghost.add(
      new THREE.Mesh(
        slab,
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.22, depthWrite: false }),
      ),
      new THREE.LineSegments(new THREE.EdgesGeometry(slab), new THREE.LineBasicMaterial()),
    );
    this.ghost.visible = false;
    this.scene.add(this.ghost);
  }

  private addPoint() {
    const point = new THREE.Group();
    const wall = new THREE.CylinderGeometry(ZONE.radius, ZONE.radius, 1.6, 72, 1, true).translate(0, 0.8, 0),
      up = wall.attributes.position,
      fade = new Float32Array(up.count * 4);
    for (let i = 0; i < up.count; i++) fade.set([1, 1, 1, up.getY(i) > 0.8 ? 0 : 1], i * 4);
    wall.setAttribute('color', new THREE.BufferAttribute(fade, 4));
    point.add(
      new THREE.Mesh(
        new THREE.RingGeometry(ZONE.radius - 0.14, ZONE.radius, 72).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
      ),
      new THREE.Mesh(
        wall,
        new THREE.MeshBasicMaterial({
          transparent: true,
          depthWrite: false,
          vertexColors: true,
          side: THREE.DoubleSide,
        }),
      ),
    );
    this.points.push(point);
    this.scene.add(point);
  }

  /** Takes on the colors in use, whatever map is up. */
  repaint() {
    this.fog.color.setHex(COLOR.sky);
    this.sky.uniforms.a.value.setHex(COLOR.sky);
    this.sky.uniforms.b.value.setHex(COLOR.zenith);
    this.sky.uniforms.glare.value = dark ? 0.12 : 1;
    this.lines.color.setHex(COLOR.line);
    this.lines.opacity = dark ? 0.3 : 0.42;
    const a = this.arena;
    this.arena = null;
    if (a) this.setArena(a);
    this.was = -1;
  }

  /** The time of day: how far the match has got, how dark that makes it, and how far you see. */
  setHour(h: number, night: number, sight: number) {
    const range = this.light.material.uniforms.fogRange.value as THREE.Vector2,
      far = Math.min(sight, NIGHT.day);
    // The dark closes in on the map. People stand out from it for as long as they can be seen at all.
    range.set(lerp(34, far * 0.3, night), lerp(105, far * 1.55, night));
    if (Math.abs(h - this.was) < 0.0004) return;
    this.was = h;
    const q = this.hour;
    if (q.set(h, night)) this.light.turned();
    this.sun.position.copy(TOWARDS_SUN);
    this.sun.color.copy(SUN).multiplyScalar(Math.PI);
    this.ambient.color.copy(SKY).multiplyScalar(Math.PI);
    this.ambient.groundColor.copy(GROUND).multiplyScalar(Math.PI);
    this.fog.color.copy(q.low);
    const u = this.sky.uniforms;
    u.a.value.copy(q.low);
    u.b.value.copy(q.high);
    u.glare.value = (dark ? 0.12 : 1) * q.sun;
    u.moon.value = q.moon * (dark ? 0.6 : 1);
    (this.ingots.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.75 * night;
    this.lines.opacity = (dark ? 0.3 : 0.42) * (1 - 0.65 * night);
    this.mist.tint(q.mist, q.mistLit);
  }

  /** Hot walls and piles of lead light up what is near them once it is dark. The nearest to `near` come first. */
  private lamps(world: Pick<World, 'time' | 'pickups' | 'walls'>, near: V3) {
    const u = this.light.material.uniforms,
      night = this.hour.night,
      list: { x: number; y: number; z: number; w: number; d: number }[] = [],
      add = (x: number, y: number, z: number, w: number) =>
        list.push({ x, y, z, w, d: Math.hypot(x - near.x, z - near.z) });
    if (night > 0.01) {
      for (const p of world.pickups)
        if (p.pile >= 0) add(p.pos.x, p.pos.y + 0.7, p.pos.z, 0.75 + 0.06 * Math.sin(world.time * 3 + p.id));
      for (const w of world.walls) {
        const heat = 1 - (world.time - w.born) / NIGHT.wall;
        if (heat > 0) add(w.box.turn!.x, w.box.min.y + 1, w.box.turn!.z, 2.2 * Math.sqrt(heat));
      }
      list.sort((a, b) => a.d - b.d);
    }
    u.lampCount.value = Math.min(LAMPS, list.length);
    for (let i = 0; i < u.lampCount.value; i++) {
      const { x, y, z, w } = list[i];
      (u.lamps.value as THREE.Vector4[])[i].set(x, y, z, w * night);
    }
    this.glows.forEach((g, i) => {
      const at = list[i];
      g.intensity = at ? at.w * night * 7 : 0;
      if (at) g.position.set(at.x, at.y, at.z);
    });
  }

  /** Outline of the wall you are about to build: where it goes, which way it faces, and whether it can. */
  plan(p: { box: Box; yaw: number; ok: boolean } | null) {
    this.ghost.visible = !!p;
    if (!p) return;
    this.ghost.position.set(p.box.turn!.x, p.box.min.y, p.box.turn!.z);
    this.ghost.rotation.y = p.yaw;
    const color = p.ok ? COLOR.line : COLOR.hot;
    for (const m of this.ghost.children as (THREE.Mesh | THREE.LineSegments)[])
      (m.material as THREE.MeshBasicMaterial).color.setHex(color);
  }

  /**
   * The spots to hold: each a ring on the ground and a low glowing curtain that shows over cover. While one is being
   * taken the curtain is in the color of whoever is taking it, and grows as they get there. `flash` lights it up, 0 to 1.
   */
  zones(
    list: {
      at: V3;
      open: boolean;
      color: number;
      t: number;
      flash: number;
      taking?: { color: number; k: number };
    }[],
  ) {
    while (this.points.length < list.length) this.addPoint();
    this.points.forEach((p, i) => {
      const z = list[i];
      p.visible = !!z;
      if (!z) return;
      p.position.set(z.at.x, 0.03, z.at.z);
      const [ring, curtain] = p.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[];
      ring.material.color.setHex(z.color);
      curtain.material.color.setHex(z.taking?.color ?? z.color);
      ring.material.opacity = z.open ? 0.9 : 0.35 + 0.2 * Math.sin(z.t * 5);
      curtain.material.opacity = (z.open ? 0.26 : 0.12) + 0.3 * z.flash;
      curtain.scale.y = (z.taking ? 0.3 + 1.1 * z.taking.k : 1) + 2 * z.flash;
    });
  }

  flags(list: Banner[], t: number) {
    while (this.standards.length < list.length) {
      const s = new Standard();
      this.standards.push(s);
      this.scene.add(s.stand, s.pole);
    }
    this.standards.forEach((s, i) => {
      if (list[i]) s.set(list[i], t);
      else s.stand.visible = s.pole.visible = false;
    });
  }

  private pool(g: THREE.BufferGeometry, m: THREE.Material, count: number) {
    const mesh = new THREE.InstancedMesh(g, m, count);
    mesh.count = 0;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  /** Swaps in a map. Everything that never moves is merged by material, so a big map costs a dozen draws, not hundreds. */
  setArena(a: Arena) {
    if (a === this.arena) return;
    this.arena = a;
    this.world.traverse(o => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
    });
    this.world.clear();
    this.floor?.dispose();
    this.floor = a.tiles ? new Floor(a.tiles, this.light.material, this.lines, !isDeep(a)) : null;
    if (this.floor) this.world.add(this.floor.mesh, this.floor.edges);
    this.light.material.uniforms.glow.value = a.melt === undefined ? 0 : 1;
    const chunks = new Map<string, THREE.BufferGeometry[]>(),
      edges: THREE.BufferGeometry[] = [],
      casters: THREE.BufferGeometry[] = [];
    for (const b of a.boxes) {
      if (b.kind === 'tile') continue;
      if (b.kind === 'melt') {
        const pool = new THREE.Mesh(
          new THREE.PlaneGeometry(a.half * 2, a.half * 2).rotateX(-Math.PI / 2),
          this.melt,
        );
        pool.position.y = a.melt ?? 0;
        this.world.add(pool);
        continue;
      }
      const g = solid(b);
      if (b.kind !== 'floor') casters.push(g.clone());
      if (b.kind !== 'floor' && b.kind !== 'bound') edges.push(new THREE.EdgesGeometry(g));
      const x = Math.floor((b.min.x + b.max.x) / 2 / CHUNK),
        z = Math.floor((b.min.z + b.max.z) / 2 / CHUNK),
        key = b.kind === 'floor' ? 'floor' : b.kind === 'bound' ? `bound${b.min.x},${b.min.z}` : `${x},${z}`;
      painted(
        g,
        b.kind === 'wall' ? COLOR.lead : isDeep(a) && b.kind === 'block' ? COLOR.steel : COLOR[b.kind],
      );
      keepFaces(g, b.kind === 'floor' ? [2] : b.min.y < 0.01 ? [0, 1, 2, 4, 5] : [0, 1, 2, 3, 4, 5]);
      chunks.set(key, [...(chunks.get(key) ?? []), g]);
    }
    for (const [key, list] of chunks) this.still(list, key === 'floor' ? 5 : 0);
    this.world.add(new THREE.LineSegments(mergeGeometries(edges), this.lines));
    const shape = mergeGeometries(casters);
    this.mist.setStill(shape, this.floor?.mesh ?? null);
    this.light.setStill(
      shape,
      a.half,
      this.floor && { mesh: this.floor.mesh, top: isDeep(a) ? this.floor.top : 0 },
    );
    for (const g of [...edges, ...casters]) g.dispose();
    this.skyline(a.half);
  }

  /** Joins shapes into one draw. It sits at its own middle, which is what near-to-far sorting goes by. */
  private still(list: THREE.BufferGeometry[], order: number) {
    const g = mergeGeometries(list);
    for (const q of list) q.dispose();
    g.computeBoundingBox();
    const c = g.boundingBox!.getCenter(new THREE.Vector3()),
      m = new THREE.Mesh(g.translate(-c.x, -c.y, -c.z), this.light.material);
    m.position.copy(c);
    m.updateMatrix();
    m.matrixAutoUpdate = false;
    m.renderOrder = order;
    this.world.add(m);
  }

  /** Shadows, then the picture. `near` is what the moving shadows centre on. */
  render(r: THREE.WebGLRenderer, cam: THREE.Camera, near: THREE.Vector3, flash: THREE.PointLight) {
    r.info.reset();
    this.light.render(r, this.scene, near, flash);
    this.mist.render(r);
    this.mist.draw(r, this.scene, cam);
  }

  /** A foundry town fading into the haze. */
  private skyline(half: number) {
    let seed = 5;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + rnd() * 0.1,
        r = half + 22 + rnd() * 30,
        h = 5 + rnd() * 15;
      const stack = rnd() < 0.3;
      parts.push(
        (stack
          ? new THREE.CylinderGeometry(0.9, 1.5, h + 12, 14)
          : new THREE.BoxGeometry(5 + rnd() * 9, h, 5 + rnd() * 9)
        )
          .rotateY(-a)
          .translate(Math.cos(a) * r, (stack ? h + 12 : h) / 2 - 3, Math.sin(a) * r),
      );
    }
    parts.push(new THREE.CircleGeometry(150, 40).rotateX(-Math.PI / 2).translate(0, -3, 0));
    this.still(
      parts.map(g => painted(g, COLOR.far)),
      6,
    );
  }

  hitWall(id: number) {
    const w = this.walls.get(id);
    if (w) w.shake = 1;
  }

  update(world: Pick<World, 'time' | 'slugs' | 'pickups' | 'walls' | 'tiles'>, near: V3, dt: number) {
    const t = world.time;
    this.lamps(world, near);
    this.melt.uniforms.time.value = t;
    if (this.floor && world.tiles && this.floor.show(world.tiles)) this.light.changed();
    // Slugs arrive glowing and cool to grey.
    this.slugs.count = world.slugs.length;
    world.slugs.forEach((s, i) => {
      const heat = clamp(1 - (t - s.born) / 2.2, 0, 1);
      dummy.position.set(s.pos.x, s.pos.y, s.pos.z);
      dummy.quaternion.setFromUnitVectors(Z, n.set(s.normal.x, s.normal.y, s.normal.z));
      const k = 0.75 + Math.sqrt(s.value) * 0.45;
      dummy.scale.set(k, k, k * 0.45);
      dummy.updateMatrix();
      this.slugs.setMatrixAt(i, dummy.matrix);
      this.slugs.setColorAt(i, tint.lerpColors(COLD, HOT, heat * heat));
    });
    this.flush(this.slugs);

    let g = 0,
      q = 0,
      r = 0;
    for (const p of world.pickups) {
      if (p.pile < 0) {
        if (g >= 200) continue;
        dummy.position.set(p.pos.x, p.pos.y + 0.03, p.pos.z);
        dummy.rotation.set(p.id, p.id * 2, 0);
        dummy.scale.setScalar(0.7 + Math.min(1, p.value / 15) * 0.6);
        dummy.updateMatrix();
        this.globs.setMatrixAt(g, dummy.matrix);
        this.globs.setColorAt(g++, tint.lerpColors(COLD, HOT, clamp(1.2 - (t - p.born) / 2.5, 0.12, 1)));
        continue;
      }
      const pop = clamp((t - p.born) * 3, 0, 1),
        y = p.pos.y + 0.42 + Math.sin(t * 2 + p.id) * 0.05;
      for (const [x, dy, z, ry] of [
        [-0.14, 0, 0, 0],
        [0.14, 0, 0, 0],
        [0, 0.19, 0, Math.PI / 2],
      ]) {
        const a = t * 0.7 + p.id;
        dummy.position.set(
          p.pos.x + Math.cos(a) * x + Math.sin(a) * z,
          y + dy,
          p.pos.z - Math.sin(a) * x + Math.cos(a) * z,
        );
        dummy.rotation.set(0, a + ry, 0);
        dummy.scale.setScalar(pop);
        dummy.updateMatrix();
        this.ingots.setMatrixAt(q++, dummy.matrix);
      }
      dummy.position.set(p.pos.x, p.pos.y + 0.02, p.pos.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(pop * (1 + Math.sin(t * 2 + p.id) * 0.04));
      dummy.updateMatrix();
      this.rings.setMatrixAt(r++, dummy.matrix);
    }
    this.globs.count = g;
    this.ingots.count = q;
    this.rings.count = r;
    for (const m of [this.globs, this.ingots, this.rings]) this.flush(m);

    const alive = new Set<number>();
    for (const w of world.walls) {
      alive.add(w.id);
      let v = this.walls.get(w.id);
      if (!v) {
        const mat = matte({
          color: 0x707987,
          roughness: 0.42,
          metalness: 0.45,
          emissive: 0xff9a30,
        });
        const group = new THREE.Group(),
          { x, z, hx, hz } = w.box.turn!;
        const slab = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, 1.9, hz * 2).translate(0, 0.95, 0), mat);
        slab.layers.enable(CASTER);
        group.add(slab);
        // Two raised ribs, so it reads as cast metal rather than another block.
        for (const f of [-0.32, 0.32]) {
          const rib = new THREE.Mesh(
            new THREE.BoxGeometry(0.14, 1.9, hz * 2 + 0.08).translate(0, 0.95, 0),
            mat,
          );
          rib.position.x = f * hx * 2;
          rib.layers.enable(CASTER);
          group.add(rib);
        }
        group.position.set(x, w.box.min.y, z);
        group.rotation.order = 'YXZ';
        this.scene.add(group);
        const shade = new THREE.Mesh(slab.geometry);
        this.mist.solid.add(shade);
        v = { group, mat, hp: w.hp, shake: 0, shade };
        this.walls.set(w.id, v);
      }
      if (w.hp < v.hp) {
        v.shake = 1;
      }
      v.hp = w.hp; // a replay can also take it back up
      v.shake = Math.max(0, v.shake - dt * 6);
      const age = t - w.born,
        k = clamp(age / 0.22, 0, 1),
        rise = 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2;
      v.group.scale.y = Math.max(0.02, rise) * (1 - w.mined * (1 - LEAD.wallLeft));
      v.group.rotation.set(v.shake * 0.03, w.yaw, 0);
      v.shade.position.copy(v.group.position);
      v.shade.rotation.copy(v.group.rotation);
      v.shade.scale.copy(v.group.scale);
      const heat = Math.max(
        clamp(1 - age / 1.6, 0, 1),
        0.55 * this.hour.night * Math.sqrt(clamp(1 - age / NIGHT.wall, 0, 1)),
      );
      v.mat.emissiveIntensity = heat * 0.95 + v.shake * 0.12 + w.mined * 0.8;
      v.mat.color
        .setHex(0x707987)
        .multiplyScalar((0.55 + 0.45 * clamp(w.hp / LEAD.wallHp, 0, 1)) * (1 - heat * 0.85));
    }
    for (const [id, v] of this.walls) {
      if (alive.has(id)) continue;
      this.scene.remove(v.group);
      this.mist.solid.remove(v.shade);
      v.group.traverse(o => {
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      });
      v.mat.dispose();
      this.walls.delete(id);
    }
  }

  private flush(m: THREE.InstancedMesh) {
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }
}
