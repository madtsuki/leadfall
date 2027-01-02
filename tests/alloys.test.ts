import { describe, expect, it } from 'vitest';
import { Bot, SKILLS, STYLES } from '../src/ai/bot';
import {
  type Alloy,
  ALLOY,
  ALLOYS,
  killPay,
  killsIn,
  type Lobby,
  ORE,
  showing,
  spentOn,
  taper,
  tierOf,
  tiersIn,
  TREE,
  withTier,
} from '../src/sim/alloys';
import { FOUNDRY, mk } from '../src/sim/arena';
import { DT, HZ, LEAD, POST, WEAPONS } from '../src/sim/config';
import { MAPS } from '../src/sim/maps';
import { v3 } from '../src/sim/math';
import { emptyInput, type Ev, type Input, World, type WorldOptions } from '../src/sim/world';

const floor = mk('floor', 0, -1, 0, 120, 1, 120),
  arena = { ...FOUNDRY, half: 60, tiles: undefined, scrap: [], boxes: [floor] };
/** You at the middle, facing someone `gap` metres off, both with nothing. The fight is on. */
function match(gap = 10, o: WorldOptions = {}) {
  const w = new World(1, { alloys: true, arena, ...o });
  w.phase = 'live';
  w.players.forEach((p, i) => {
    p.pos = v3(0, 0, i ? -gap : 0);
    p.safe = 0;
  });
  return w;
}
const give = (w: World, id: number, a: Alloy, n: number) => (w.builds[id] = withTier(w.builds[id], a, n));
function run(w: World, secs: number, mine: Partial<Input> = {}) {
  const out: Ev[] = [];
  for (let i = 0; i < Math.round(secs * HZ); i++) {
    w.step(
      w.players.map((p, n) => ({ ...emptyInput(), yaw: p.yaw, ...(n ? {} : mine) })),
      DT,
    );
    out.push(...w.events);
    w.events.length = 0;
  }
  return out;
}
const pick = (w: World, a: Alloy) => run(w, DT, { alloy: ALLOYS.indexOf(a) + 1 });
const hurt = (
  w: World,
  to: number,
  dmg: number,
  head = false,
  weapon: 'smg' | 'melee' = 'smg',
  plain = dmg,
) => {
  const v = w.players[to];
  return w['damage'](v, to ? 0 : 1, dmg, head, v3(v.pos.x, 1, v.pos.z), v3(0, 0, -1), 0, weapon, plain);
};

describe('builds', () => {
  it('keep every alloy apart', () => {
    let b = 0;
    ALLOYS.forEach((a, i) => (b = withTier(b, a, i % 4)));
    ALLOYS.forEach((a, i) => expect(tierOf(b, a)).toBe(i % 4));
    expect(tiersIn(withTier(0, 'plate', 2))).toBe(2);
    expect(spentOn(withTier(0, 'plate', 2))).toBe(ORE.cost[0] + ORE.cost[1]);
  });
});

describe('ore', () => {
  it('comes from damage and kills, and only where there are alloys', () => {
    const w = match();
    hurt(w, 1, 40);
    expect(w.ore[0]).toBeCloseTo(40 * ORE.damage * w.killPay);
    hurt(w, 1, 90);
    expect(w.ore[0]).toBeGreaterThan((100 * ORE.damage + ORE.kill) * w.killPay * 0.9);
    const plain = match(10, { alloys: false });
    hurt(plain, 1, 200);
    expect(plain.ore[0]).toBe(0);
  });
  it('pays more for someone with more alloys than you', () => {
    const even = match(),
      rich = match();
    rich.builds[1] = withTier(withTier(0, 'mason', 2), 'furnace', 1);
    hurt(even, 1, 200);
    hurt(rich, 1, 200);
    expect(rich.ore[0] - even.ore[0]).toBeGreaterThan(3 * ORE.bounty * 0.8);
    expect(rich.ore[0] - even.ore[0]).toBeLessThanOrEqual(3 * ORE.bounty);
  });
  it('pays less for each kill the more of them a match leads to', () => {
    const m: Lobby = {
        rules: 'ffa',
        players: 6,
        teams: 6,
        rounds: 4,
        target: 10,
        time: 600,
        lives: Infinity,
      },
      ffa = (o: Partial<Lobby>) => killPay({ ...m, ...o });
    expect(ffa({ target: 30 })).toBeLessThan(ffa({ target: 10 }) / 2);
    expect(ffa({ target: 5 })).toBeGreaterThan(ffa({ target: 10 }));
    // Few get to 30 kills when there are only five minutes for it.
    expect(ffa({ target: 30, time: 300 })).toBeGreaterThan(ffa({ target: 30 }));
    const teams = { rules: 'kills', players: 10, teams: 2, target: 50 };
    expect(ffa({ ...teams, players: 4 })).toBeLessThan(ffa(teams));
    expect(ffa({ ...teams, lives: 1 })).toBe(ORE.payMost);
    for (const rules of ['ffa', 'kills', 'point', 'domination', 'flag', 'rounds'])
      for (const time of [300, Infinity])
        for (const target of [1, 75, 500]) {
          const pay = ffa({ rules, time, target, teams: 2 });
          expect(pay).toBeGreaterThanOrEqual(ORE.payLeast);
          expect(pay).toBeLessThanOrEqual(ORE.payMost);
        }
    expect(killsIn({ ...m, rules: 'rounds', teams: 2, players: 2 })).toBeLessThan(4);
  });
  it('never buys everything, however long it goes on', () => {
    const w = match(10, { rules: 'ffa', players: 2, target: 1e9, time: 0 });
    for (let i = 0; i < 500; i++) {
      Object.assign(w.players[1], { alive: true, hp: 100, safe: 0 });
      hurt(w, 1, 200);
    }
    expect(w.ore[0]).toBeLessThan(TREE);
    expect(taper(100, 0)).toBe(100);
    expect(taper(100, TREE * 2)).toBe(0);
  });
  it('comes from taking a point and standing on it in domination', () => {
    const w = new World(1, { alloys: true, rules: 'domination', players: 4, teams: 2, arena: MAPS.causeway });
    w.phase = 'live';
    w.players.forEach(p => (p.pos = v3(0, 50, 0)));
    const me = w.players[0],
      stand = (secs: number) => {
        for (let i = 0; i < secs * HZ; i++) {
          me.pos = { ...w.posts[0].at };
          w.step(w.players.map(emptyInput), DT);
        }
      };
    stand(POST.take + 0.2);
    expect(w.posts[0].team).toBe(me.team);
    expect(w.ore[0]).toBeGreaterThanOrEqual(ORE.take * 0.98);
    const had = w.ore[0];
    stand(2);
    expect(w.ore[0] - had).toBeCloseTo(2 * ORE.hold, 0);
  });
});

describe('taking an alloy', () => {
  it('ties your hands in a fight, and is paid for when it is done', () => {
    const w = match();
    w.ore[0] = 130;
    expect(pick(w, 'plate').some(e => e.t === 'smelt')).toBe(true);
    expect(run(w, ALLOY.time * 0.8, { fire: true }).some(e => e.t === 'shot')).toBe(false);
    expect(w.ore[0]).toBe(130);
    const done = run(w, ALLOY.time * 0.4);
    expect(done.find(e => e.t === 'alloy')).toMatchObject({ p: 0, alloy: 'plate', tier: 1 });
    expect(w.ore[0]).toBe(130 - ORE.cost[0]);
  });
  it('can be called off, and costs nothing then', () => {
    const w = match();
    w.ore[0] = 500;
    pick(w, 'glass');
    expect(w.players[0].smelt).toBeGreaterThan(0);
    pick(w, 'glass');
    run(w, ALLOY.time + 0.2);
    expect([w.ore[0], w.builds[0]]).toEqual([500, 0]);
  });
  it('is lost along with you, but the ore is not', () => {
    const w = match(10, { rules: 'ffa', players: 2, respawn: 3 });
    w.ore[0] = 200;
    pick(w, 'glass');
    hurt(w, 0, 500);
    expect([w.players[0].smelt, w.ore[0], w.builds[0]]).toEqual([0, 200, 0]);
  });
  it('is at once while you are out', () => {
    const w = match(10, { rules: 'ffa', players: 2, respawn: 3 });
    w.ore[0] = 1000;
    hurt(w, 0, 500);
    pick(w, 'mason');
    expect(tierOf(w.builds[0], 'mason')).toBe(1);
  });
  it('is refused without the ore, when full, and for a second mastery', () => {
    const w = match();
    const no = (a: Alloy) => pick(w, a).find(e => e.t === 'refused');
    expect(no('glass')).toMatchObject({ no: 'ore' });
    w.ore[0] = 9999;
    give(w, 0, 'glass', 3);
    expect(no('glass')).toMatchObject({ no: 'full' });
    give(w, 0, 'plate', 2);
    expect(no('plate')).toMatchObject({ no: 'one' });
  });
  it('lasts through death and into the next round', () => {
    const w = match(10, { rules: 'rounds', rounds: 3 });
    give(w, 0, 'quicksilver', 2);
    hurt(w, 1, 500);
    run(w, 12);
    expect(w.round).toBe(2);
    expect(tierOf(w.builds[0], 'quicksilver')).toBe(2);
  });
  it('is free on the range, and comes off again', () => {
    const w = new World(1, { rules: 'practice', alloys: true });
    for (let i = 1; i <= 3; i++) {
      pick(w, 'furnace');
      expect(tierOf(w.builds[0], 'furnace')).toBe(i);
    }
    pick(w, 'furnace');
    expect(w.builds[0]).toBe(0);
  });
  it('does nothing in a match without alloys', () => {
    const w = match(10, { alloys: false });
    w.ore[0] = 999;
    give(w, 0, 'quicksilver', 3);
    pick(w, 'plate');
    run(w, 2);
    expect(w.tier(0, 'quicksilver')).toBe(0);
    expect(tierOf(w.builds[0], 'plate')).toBe(0);
  });
});

describe('what alloys do', () => {
  const far = (w: World) => {
    const z = w.players[0].pos.z;
    run(w, 1, { mz: 1, yaw: Math.PI });
    return Math.abs(w.players[0].pos.z - z);
  };
  it('quicksilver runs faster, and faster still after a kill', () => {
    const plain = far(match(40)),
      w = match(40);
    give(w, 0, 'quicksilver', 3);
    const quick = far(w);
    expect(quick / plain).toBeCloseTo(ALLOY.quicksilver.speed, 1);
    hurt(w, 1, 500);
    expect(w.players[0].rush).toBeGreaterThan(0);
    expect(w.pace(w.players[0])).toBeGreaterThan(ALLOY.quicksilver.speed);
  });
  it('glass hides you from afar while still, and not once you shoot', () => {
    const w = match(30),
      [me, foe] = w.players;
    give(w, 0, 'glass', 2);
    run(w, 2);
    expect(w.glimpse(foe, me)).toBeCloseTo(1 - ALLOY.glass.faint);
    expect(w.spotted([foe], me)).toBe(true);
    give(w, 0, 'glass', 3);
    run(w, 2);
    expect(w.glimpse(foe, me)).toBeLessThan(ALLOY.glass.unseen);
    expect(w.spotted([foe], me)).toBe(false);
    me.lead = 50;
    run(w, 0.3, { fire: true });
    expect(w.glimpse(foe, me)).toBeGreaterThan(0.9);
    expect(w.spotted([foe], me)).toBe(true);
    // Right next to someone it hides nothing.
    expect(showing(ALLOY.glass.gone, 2)).toBe(1);
  });
  it('lodestone turns damage into lead and health, but not damage to a shield', () => {
    const w = match();
    give(w, 0, 'lodestone', 3);
    const me = w.players[0];
    me.hp = 50;
    me.lead = 10;
    w.players[1].shield = 20;
    hurt(w, 1, 20);
    expect([me.hp, me.lead]).toEqual([50, 10]);
    hurt(w, 1, 50);
    expect(me.hp).toBeCloseTo(50 + 50 * ALLOY.lodestone.health);
    expect(me.lead).toBeCloseTo(10 + 50 * ALLOY.lodestone.lead);
  });
  it('a shield counts the same for whoever hits it and whoever wears it', () => {
    const w = match(3);
    w.players[1].shield = 5;
    w.players[0].weapon = 'pistol';
    run(w, 1.5, { fire: true, aim: v3(0, 1.1, -3) });
    expect(w.players[1].shield).toBe(0);
    expect(w.stats[0].damage).toBeGreaterThan(5);
    expect(w.stats[1].taken).toBeCloseTo(w.stats[0].damage, 6);
  });
  it('lodestone pulls in lead, but not what you have just thrown away', () => {
    const w = match(40),
      me = w.players[0],
      lie = { id: 900, vel: v3(), value: 5, rest: true, born: 0, pile: -1 };
    give(w, 0, 'lodestone', 1);
    me.lead = 0;
    w.pickups = [{ ...lie, pos: v3(2.5, 0.1, 0), not: me.life }];
    run(w, 0.5);
    expect(me.lead).toBe(0);
    w.pickups = [{ ...lie, pos: v3(2.5, 0.1, 0) }];
    run(w, 0.5);
    expect(me.lead).toBe(5);
  });
  it('plate heals on into a shield, which goes first and sooner to a blow', () => {
    const w = match(),
      me = w.players[0];
    give(w, 0, 'plate', 1);
    me.lead = 100;
    run(w, 6, { heal: true });
    expect(me.shield).toBeCloseTo(ALLOY.plate.shield[1], 0);
    expect(me.lead).toBeLessThan(100);
    hurt(w, 0, 10);
    expect(me.hp).toBe(100);
    expect(me.shield).toBeCloseTo(ALLOY.plate.shield[1] - 10, 0);
    me.shield = 20;
    hurt(w, 0, 10, false, 'melee');
    expect([me.hp, me.shield]).toEqual([100, 0]);
  });
  it('a helmet takes the sting out of one headshot', () => {
    const w = match(),
      me = w.players[0];
    give(w, 0, 'plate', 3);
    me.helm = true;
    hurt(w, 0, 60, true, 'smg', 30);
    expect([me.hp, me.helm]).toEqual([70, false]);
    hurt(w, 0, 60, true, 'smg', 30);
    expect(me.hp).toBe(10);
  });
  it('furnace shoots faster, and for free after a kill', () => {
    const w = match(),
      me = w.players[0];
    me.owned.add('smg');
    me.weapon = 'smg';
    give(w, 0, 'furnace', 3);
    expect(w.intervalOf(me)).toBeCloseTo(WEAPONS.smg.interval / ALLOY.furnace.rate);
    expect(w.shotCost(me)).toBe(WEAPONS.smg.perShot);
    hurt(w, 1, 500);
    expect(w.shotCost(me)).toBe(0);
  });
  it('mason builds cheaper and stronger', () => {
    const w = match(),
      me = w.players[0];
    give(w, 0, 'mason', 2);
    me.lead = ALLOY.mason.cost;
    run(w, DT, { wall: true });
    run(w, 0.3);
    expect(w.walls.length).toBe(1);
    expect(w.walls[0].full).toBe(ALLOY.mason.hp);
    expect(ALLOY.mason.hp).toBeGreaterThan(LEAD.wallHp);
  });
});

describe('bots', () => {
  it('buy alloys, never more than one mastery, and never owe ore', () => {
    const w = new World(5, { alloys: true, rules: 'ffa', players: 2, target: 99, time: 0, respawn: 1 }),
      styles = Object.values(STYLES),
      bots = w.players.map((_, i) => new Bot(i, SKILLS.normal, i + 3, [], styles[i]));
    w.ore.fill(600);
    for (let i = 0; i < 40 * HZ; i++) {
      w.step(bots.map(b => b.update(w, DT)));
      w.events.length = 0;
      for (const n of w.ore) expect(n).toBeGreaterThanOrEqual(0);
    }
    for (const b of w.builds) {
      expect(tiersIn(b)).toBeGreaterThan(1);
      expect(ALLOYS.filter(a => tierOf(b, a) === 3).length).toBeLessThan(2);
    }
  });
  it('go on to what they can have when somebody else mastered another in their place', () => {
    const w = new World(1, { alloys: true }),
      bot = new Bot(0, SKILLS.normal, 3),
      [a, b] = bot.taste,
      other = ALLOYS.find(q => !bot.taste.slice(0, 3).includes(q))!;
    w.ore[0] = 5000;
    w.builds[0] = withTier(withTier(withTier(0, a, 2), b, 1), other, 3);
    const shop = (bot as unknown as { shop: (w: World, p: unknown) => number }).shop(w, w.players[0]);
    expect(ALLOYS[shop - 1]).toBe(b);
  });
});
