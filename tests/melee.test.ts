import { describe, expect, it } from 'vitest';
import { FOUNDRY, liveBoxes, mk } from '../src/sim/arena';
import { Bot, type Skill, SKILLS } from '../src/ai/bot';
import { HZ, LEAD, MELEE, MOVE, WEAPONS, type WeaponId } from '../src/sim/config';
import { v3 } from '../src/sim/math';
import { addMatch, loadCareer, shotsOf } from '../src/sim/stats';
import { emptyInput, type Ev, type Input, World } from '../src/sim/world';
import { Lab } from './netlab';

/** Two players on an empty floor, the second this far in front of the first, who faces -Z. */
function pair(gap: number, side = 0, extra: ReturnType<typeof mk>[] = []) {
  const arena = { ...FOUNDRY, boxes: [...FOUNDRY.boxes.filter(b => b.kind === 'floor'), ...extra] },
    w = new World(1, { arena });
  while (w.phase !== 'live') w.step([emptyInput(), emptyInput()]);
  w.players[0].pos = v3(0, 0, 0);
  w.players[1].pos = v3(side, 0, -gap);
  w.events = [];
  return w;
}
const act = (w: World, o: Partial<Input>, secs = 1 / HZ) => {
  const seen: Ev[] = [];
  for (let i = 0; i < Math.round(secs * HZ); i++) {
    w.step([{ ...emptyInput(), ...o }, emptyInput()]);
    seen.push(...w.events.splice(0));
  }
  return seen;
};
const count = (list: Ev[], t: Ev['t']) => list.filter(e => e.t === t).length;
const arm = (w: World, g: WeaponId, lead = 100) => {
  const p = w.players[0];
  p.owned.add(g);
  p.weapon = g;
  p.lead = lead;
};

describe('melee', () => {
  it('hurts someone in reach at once, for no lead, with any gun', () => {
    for (const g of ['pistol', 'smg', 'shotgun', 'sniper'] as const) {
      const w = pair(1.3);
      arm(w, g, 0);
      const seen = act(w, { melee: true });
      expect(seen).toContainEqual({ t: 'swing', p: 0, hit: true, end: null });
      expect(w.players[1].hp).toBe(100 - MELEE.damage);
      expect(w.players[0].lead).toBe(0);
    }
  });
  it('misses who is too far, to the side, behind, or past a wall', () => {
    const wall = mk('block', 0, 0, -0.8, 3, 3, 0.2);
    for (const w of [pair(MELEE.reach + 0.2), pair(0.3, 1.5), pair(-1.5), pair(1.3, 0, [wall])]) {
      const seen = act(w, { melee: true });
      expect(count(seen, 'swing')).toBe(1);
      expect(count(seen, 'hit')).toBe(0);
      expect(w.players[1].hp).toBe(100);
    }
  });
  it('carries you in when it lands from a distance, no faster than a sprint, and not when it misses', () => {
    const moved = (gap: number) => {
      const w = pair(gap);
      act(w, { melee: true }, 0.25);
      return -w.players[0].pos.z;
    };
    expect(moved(MELEE.reach - 0.1)).toBeGreaterThan(0.2);
    expect(moved(MELEE.reach - 0.1)).toBeLessThan(MELEE.reach - MELEE.lunge);
    expect(moved(MELEE.lunge - 0.1)).toBeCloseTo(0);
    expect(moved(MELEE.reach + 0.3)).toBeCloseTo(0);
    const w = pair(MELEE.reach - 0.1);
    w.players[0].vel = v3(0, 0, -MOVE.sprint);
    act(w, { melee: true, mz: 1, sprint: true });
    expect(Math.hypot(w.players[0].vel.x, w.players[0].vel.z)).toBeLessThanOrEqual(MOVE.sprint + 1e-6);
  });
  it('can be missed by bots, the better ones less', () => {
    const rate = (skill: Skill) => {
      let shots = 0,
        hits = 0;
      for (let seed = 1; seed <= 40; seed++) {
        const w = pair(3),
          bot = new Bot(0, skill, seed),
          foe = w.players[1];
        w.players[0].weapon = 'pistol';
        for (let t = 0; t < 6 * HZ; t++) {
          w.players[0].hp = foe.hp = 100;
          w.players[0].lead = 0;
          // In and out of reach, as someone fighting up close is.
          foe.pos = v3(w.players[0].pos.x, 0, w.players[0].pos.z - 2.1 - 0.9 * Math.sin((t / HZ) * 5));
          w.step([bot.update(w, 1 / HZ), emptyInput()]);
          w.events = [];
        }
        shots += w.stats[0].melee.shots;
        hits += w.stats[0].melee.hits;
      }
      expect(shots).toBeGreaterThan(40);
      return hits / shots;
    };
    const [easy, hard] = [rate(SKILLS.easy), rate(SKILLS.hard)];
    expect(easy).toBeLessThan(0.85);
    expect(hard).toBeGreaterThan(easy);
  });
  it('held down, lands again and again until it kills, and the kill says how it was made', () => {
    const w = pair(1),
      blows = Math.ceil(100 / MELEE.damage),
      seen: Ev[] = [];
    for (let i = 0; i < blows; i++) {
      // Each blow shoves them back a little, so stay with them.
      w.players[1].pos = v3(0, 0, -1);
      seen.push(...act(w, { melee: true }, MELEE.interval));
    }
    expect(count(seen, 'swing')).toBe(blows);
    expect(seen.find(e => e.t === 'death')).toMatchObject({ p: 1, by: 0, weapon: 'melee', head: false });
  });
  it('never lands together with a shot, whichever comes first or gun is swapped to', () => {
    const w = pair(1.3);
    arm(w, 'shotgun');
    act(w, { fire: true, aim: v3(30, 20, 30) });
    const wait = WEAPONS.shotgun.interval * MELEE.afterShot;
    act(w, { select: 'pistol' });
    expect(count(act(w, { melee: true }, wait - 0.05), 'swing')).toBe(0);
    expect(count(act(w, { melee: true }, 0.1), 'swing')).toBe(1);

    const q = pair(1.3);
    arm(q, 'shotgun');
    act(q, { melee: true });
    act(q, { select: 'pistol' });
    expect(count(act(q, { fire: true }, MELEE.recover - 0.05), 'shot')).toBe(0);
    expect(count(act(q, { fire: true }, 0.1), 'shot')).toBe(1);
  });
  it('wins over holding the trigger on an automatic', () => {
    const w = pair(1.3);
    arm(w, 'smg');
    act(w, { fire: true }, 0.3);
    expect(count(act(w, { fire: true, melee: true }, WEAPONS.smg.interval), 'swing')).toBe(1);
  });
  it('interrupts healing, but hands busy forging cannot', () => {
    const w = pair(1.3),
      p = w.players[0];
    p.hp = 40;
    act(w, { heal: true }, 0.6);
    expect(p.healing).toBeGreaterThan(0);
    expect(count(act(w, { heal: true, melee: true }), 'swing')).toBe(1);
    expect(p.healing).toBe(0);

    const q = pair(1.3);
    act(q, { select: 'smg' });
    expect(count(act(q, { melee: true }, 0.2), 'swing')).toBe(0);
  });
  it('knocks down a lead wall, and leaves no lead in it', () => {
    const w = pair(12);
    act(w, { wall: true });
    // It goes up a step away, just out of reach.
    act(w, { mz: 1 }, 0.5);
    const slugs = w.slugs.length;
    act(w, { melee: true });
    expect(w.walls[0].hp).toBe(LEAD.wallHp - MELEE.damage);
    act(w, { melee: true }, MELEE.interval * Math.ceil(LEAD.wallHp / MELEE.damage));
    expect(w.walls).toHaveLength(0);
    expect(w.slugs).toHaveLength(slugs);
    expect(w.boxes).toHaveLength(liveBoxes(w.arena).length);
  });
  it('is counted by itself, so a miss does not spoil your aim', () => {
    const w = pair(1.3);
    act(w, { melee: true });
    w.players[1].pos = v3(0, 0, -9);
    act(w, { melee: true }, MELEE.interval + 0.02);
    const s = w.stats[0];
    expect(s.melee).toEqual({ shots: 2, hits: 1, damage: MELEE.damage, kills: 0 });
    expect(s.damage).toBe(MELEE.damage);
    expect(shotsOf(s).shots).toBe(0);
    // Totals saved before there was melee start it from nothing.
    const c = loadCareer('{"matches":3,"total":{"kills":9}}');
    addMatch(c, s, true);
    expect(c.total.melee.shots).toBe(2);
    expect(c.total.kills).toBe(9);
  });
  it('is no faster a kill than a shotgun up close', () => {
    const g = WEAPONS.shotgun;
    expect(MELEE.damage).toBeLessThan(g.damage * g.pellets);
  });
});

describe('melee online', () => {
  it('lands as seen, is shown once to whoever struck, and is seen by the other', () => {
    const lab = new Lab({
      rules: { rules: 'kills', players: 2, teams: 2, time: 0 },
      people: [0, 1],
      weather: { delay: 50, jitter: 15, loss: 0.03, kind: 'udp' },
    });
    const still = (c: { world: World }) => ({ ...emptyInput(), yaw: c.world.players[0].yaw });
    for (const s of lab.seats) s.drive = still;
    lab.run(4.5);
    const ps = lab.host.world.players;
    ps[0].pos = v3(0, 0, 12);
    ps[1].pos = v3(0, 0, 10.8);
    lab.run(1);
    for (const s of lab.seats) s.events = {};
    let n = 0;
    lab.seats[0].drive = () => ({ ...emptyInput(), melee: n++ < 30 });
    lab.run(1);
    const [a, b] = lab.seats;
    expect(ps[1].hp).toBe(100 - MELEE.damage);
    expect(a.events.swing).toBe(1);
    expect(a.events.hit).toBe(1);
    expect(a.client.tally).toMatchObject({ hits: 1, agreed: 1 });
    expect(b.events.swing).toBe(1);
    expect(b.events.hit).toBe(1);
  });
});
