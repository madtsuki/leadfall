import { copy, type V3, v3 } from '../sim/math';
import { climbUp, type Player } from '../sim/world';
import { has, type Pose } from './frame';

/** Turns the poses that are sent or kept back into bodies, working out what was left out from the ones before. */
export class Puppets {
  private climbs = new Map<number, { from: V3; dir: V3; speed: number }>();

  fill(p: Player, q: Pose, dt: number) {
    p.life = q.life;
    p.alive = q.alive;
    p.hidden = has(q, 'hidden');
    // They stay where they were last seen, unseen.
    if (p.hidden) {
      p.vel = v3();
      p.forge = p.mantle = null;
      p.smelt = 0;
      this.climbs.delete(p.id);
      p.healing = p.emote = 0;
      p.sliding = p.digging = p.sprinting = false;
      return;
    }
    const came = p.vel;
    p.pos = v3(q.x, q.y, q.z);
    p.prev = p.pos;
    p.vel = v3(q.vx, q.vy, q.vz);
    p.yaw = q.yaw;
    p.pitch = q.pitch;
    p.height = q.height;
    p.hp = q.hp;
    p.heat = q.heat;
    p.weapon = q.weapon;
    p.emote = q.emote;
    p.veil = q.veil;
    p.shield = q.shield;
    p.helm = q.helm;
    p.smeltT = q.smelt && p.smelt ? p.smeltT + dt : 0;
    p.smelt = +q.smelt;
    p.rush = +q.rush;
    p.stoke = +q.stoke;
    for (const k of ['grounded', 'sprinting', 'crouching', 'ads', 'sliding', 'digging'] as const)
      p[k] = has(q, k);
    p.safe = has(q, 'safe') ? 1 : 0;
    p.healing = has(q, 'healing') ? p.healing + dt : 0;
    p.airTime = p.grounded ? 0 : p.airTime + dt;
    p.slideTime = p.sliding ? p.slideTime + dt : 0;
    p.sinceShot += dt;
    p.forge = q.forge ? { weapon: q.forge, t: p.forge?.weapon === q.forge ? p.forge.t + dt : 0 } : null;
    if (has(q, 'mantle')) {
      let climb = this.climbs.get(p.id);
      if (!climb) {
        const speed = Math.hypot(came.x, came.z),
          left = 1 - climbUp(q.climb),
          from = copy(p.pos);
        // First seen part of the way up: work back to where it began.
        if (left > 0.1) from.y = q.ledge - (q.ledge - q.y) / left;
        const dir =
          speed > 2 ? v3(came.x / speed, 0, came.z / speed) : v3(-Math.sin(p.yaw), 0, -Math.cos(p.yaw));
        this.climbs.set(p.id, (climb = { from, dir, speed }));
      }
      const { from, dir, speed } = climb;
      p.mantle = {
        t: q.climb,
        dur: 0.4,
        from,
        to: v3(from.x + dir.x * 0.6, q.ledge, from.z + dir.z * 0.6),
        dir,
        speed,
      };
    } else if (p.mantle) {
      p.mantle = null;
      this.climbs.delete(p.id);
    }
  }
}
