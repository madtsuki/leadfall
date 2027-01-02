import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS, STYLES } from '../src/ai/bot';
import { groundFor } from '../src/ai/ground';
import { sideFor } from '../src/ai/intel';
import { navFor } from '../src/ai/nav';
import { headOff, squadFor } from '../src/ai/squad';
import { Host } from '../src/net/host';
import { withTier } from '../src/sim/alloys';
import { mk, raycast } from '../src/sim/arena';
import { DT, HZ } from '../src/sim/config';
import { MAPS } from '../src/sim/maps';
import { dist, norm, rng, sub, v3 } from '../src/sim/math';
import { emptyInput, World, type WorldOptions } from '../src/sim/world';

/** A floor with a long wall across the middle, and a way round either end. */
const split = {
  half: 20,
  boxes: [mk('floor', 0, -1, 0, 40, 1, 40), mk('block', 0, 0, 0, 24, 3.2, 1)],
  spawns: [
    { pos: v3(0, 0, 10), yaw: 0, team: 0 },
    { pos: v3(0, 0, -10), yaw: Math.PI, team: 1 },
  ],
  scrap: [v3(-15, 0, 0), v3(15, 0, 0)],
  centre: v3(-15, 0, 0),
};
const live = (o: WorldOptions) => {
  const w = new World(3, o);
  w.phase = 'live';
  return w;
};
const member = (id: number, patient = 0.5) => ({ id, wits: 1, patient });

describe('what a bot makes of its situation', () => {
  it('a wall it can shoot through still hides it from others', () => {
    const w = live({ arena: split, alloys: true }),
      bot = new Bot(0, SKILLS.hard, 5) as unknown as Record<'los' | 'bare', (...a: unknown[]) => boolean>,
      [from, to] = [v3(-15, 1.5, -5), v3(-15, 1.5, 5)];
    w.builds[0] = withTier(0, 'mason', 3);
    expect(bot.bare(w, from, to)).toBe(true);
    const box = { ...mk('wall', -15, 0, 0, 3, 3, 0.4), wallId: 9 };
    w.boxes = [...w.boxes, box];
    w.walls.push({ id: 9, owner: 0, box } as (typeof w.walls)[0]);
    expect(bot.los(w, to, from)).toBe(true);
    expect(bot.bare(w, from, to)).toBe(false);
  });
  it('goes after people less on its last life', () => {
    const pushes = (left: number) => {
      const w = live({ arena: split, rules: 'kills', players: 2, teams: 2, lives: 3 });
      w.livesLeft[0] = left;
      let n = 0;
      for (let seed = 1; seed <= 400; seed++) {
        const bot = new Bot(0, SKILLS.hard, seed);
        bot.update(w, DT);
        // Close by, where there is no time to go round, and with somewhere to wait.
        const me = w.players[0],
          news = { pos: v3(me.pos.x + 4, 0, me.pos.z), hp: 100 },
          mind = bot as unknown as { choose: (...a: unknown[]) => string; stake: () => unknown };
        mind.stake = () => ({ goal: me.pos, look: news.pos });
        const play = mind.choose(w, me, news, null, (kind: string) => kind);
        n += +(play === 'push');
      }
      return n;
    };
    expect(pushes(0)).toBeLessThan(pushes(2));
  });
});

describe('what a side knows', () => {
  it('is not held against whoever takes over a seat, but is there again for whoever comes back', () => {
    const host = new Host({
        match: 1,
        seed: 1,
        rules: { rules: 'kills', players: 4, teams: 2, arena: MAPS.causeway },
        skill: 'hard',
      }),
      chases = () => sideFor(host.world, 0).studies[2].chases,
      send = () => true;
    host.join(2, 0, send);
    sideFor(host.world, 0).studies[2].chases = 0.9;
    host.leave(2);
    expect(chases()).toBe(0.5);
    host.join(2, 0, send, undefined, true);
    expect(chases()).toBe(0.9);
    host.leave(2);
    host.join(2, 0, send);
    expect(chases()).toBe(0.5);
  });
  it('has no idea of somebody who was never seen or heard', () => {
    const w = live({ arena: split }),
      bot = new Bot(0, SKILLS.hard, 5),
      side = sideFor(w, 0);
    for (let t = 0; t < HZ * 20; t++) {
      // Held where it is, so it never gets to look round the wall.
      Object.assign(w.players[0].pos, v3(0, 0, 10));
      w.step([bot.update(w, DT), emptyInput()]);
      w.events = [];
      expect(side.news[1]).toBe(null);
    }
  });
  it('hears shots through a wall, but only roughly where from', () => {
    const w = live({ arena: split }),
      bot = new Bot(0, SKILLS.normal, 5);
    for (let t = 0; t < HZ; t++) {
      Object.assign(w.players[0].pos, v3(0, 0, 10));
      w.step([bot.update(w, DT), { ...emptyInput(), fire: t % 40 < 20, aim: v3(0, 1, -20) }]);
      w.events = [];
    }
    const n = sideFor(w, 0).news[1]!;
    expect(n.seen).toBe(false);
    expect(dist(n.pos, w.players[1].pos)).toBeGreaterThan(0.2);
    expect(dist(n.pos, w.players[1].pos)).toBeLessThan(12);
  });
  it('takes a moment to get round to the others', () => {
    const w = live({ players: 4, teams: 2, arena: MAPS.causeway }),
      side = sideFor(w, 0);
    side.saw(w.players[0], w.players[2]);
    expect(side.about(0, 2)).not.toBe(null);
    expect(side.about(1, 2)).toBe(null);
    w.time += 1;
    expect(side.about(1, 2)).not.toBe(null);
    expect(sideFor(w, 1).news[2]).toBe(null);
  });
  it('learns who comes after people and who stays put, and forgets it with the match', () => {
    const study = (comes: boolean) => {
      const w = live({ arena: split }),
        side = sideFor(w, 0),
        [me, foe] = w.players;
      for (let i = 0; i < 6; i++) {
        foe.pos = v3(16, 0, -10);
        me.pos = v3(16, 0, 10);
        side.saw(me, foe);
        w.time += 4;
        if (comes) foe.pos = v3(16, 0, 3);
        side.saw(me, foe);
        w.time += 20;
      }
      return side.studies[1].chases;
    };
    expect(study(true)).toBeGreaterThan(0.75);
    expect(study(false)).toBeLessThan(0.25);
    expect(sideFor(live({ arena: split }), 0).studies[1].chases).toBe(0.5);
  });
  it('looks where nobody has looked, and where they could have got to', () => {
    const w = live({ rules: 'ffa', arena: MAPS.crucible, players: 2 }),
      side = sideFor(w, 0),
      rand = rng(4),
      me = w.players[0];
    w.time = 30;
    const last = groundFor(w.arena).closest(w.players[1].pos)!;
    w.players[1].pos = v3(last.x, last.y, last.z);
    side.saw(w.players[1], w.players[1]);
    w.time += 2;
    let near = 0;
    for (let i = 0; i < 40; i++) near += +(dist(side.search(me, 1, [], rand, 1)!, last) < 16);
    expect(near).toBeGreaterThan(30);
  });
});

describe('ground', () => {
  it('knows places to stand all over every map that holds, and tells a corner from the open', () => {
    for (const [id, a] of Object.entries(MAPS)) {
      if (a.melt !== undefined) continue;
      const g = groundFor(a),
        bare = g.perches.filter((_, i) => i % 9 === 0).map(p => g.bare(p));
      expect(g.perches.length, id).toBeGreaterThan(200);
      expect(Math.max(...bare) - Math.min(...bare), id).toBeGreaterThan(0.4);
    }
  });
  it('a way round somebody keeps out of their sight', () => {
    const nav = navFor(split),
      // Nearer the left end, where somebody is watching.
      from = v3(-4, 0, 10),
      to = v3(-4, 0, -10),
      eye = v3(-16, 1.5, -4),
      seen = (p: { x: number; y: number; z: number }) => {
        const at = v3(p.x, p.y + 1.3, p.z);
        return !raycast(split.boxes, at, norm(sub(eye, at)), dist(at, eye));
      },
      plain = nav.findPath(from, to, []),
      sly = nav.findPath(from, to, [], [], p => (seen(p) && dist(p, eye) < 12 ? 6 : 0));
    expect(Math.min(...plain.map(p => p.x))).toBeLessThan(-11);
    expect(Math.max(...sly.map(p => p.x))).toBeGreaterThan(11);
  });
});

describe('squads', () => {
  const flags = (players: number) => live({ rules: 'flag', players, teams: 2, arena: MAPS.sluice });
  it('share out the work when a flag is taken, and nobody does it twice', () => {
    const w = flags(6),
      squad = squadFor(w, 0),
      ask = () => [0, 1, 2].map(i => squad.orderFor(member(i))!.job);
    ask();
    w.time += 1;
    expect(ask()).toEqual(['take', 'take', 'take']);
    Object.assign(w.flags[0], { by: 4, away: true });
    expect(ask().filter(j => j === 'chase')).toHaveLength(1);
    Object.assign(w.flags[1], { by: 1, away: true });
    Object.assign(w.flags[0], { by: -1, away: false });
    expect(ask()[1]).toBe('carry');
    expect(ask()).toContain('escort');
  });
  it('leave to people what they are already doing', () => {
    const w = flags(6),
      squad = squadFor(w, 0);
    Object.assign(w.flags[0], { by: 4, away: true });
    // The first is a person, right behind the thief.
    w.players[0].pos = v3(w.flags[0].pos.x + 2, 0, w.flags[0].pos.z);
    squad.orderFor(member(1));
    squad.orderFor(member(2));
    w.time += 0.5;
    expect([1, 2].map(i => squad.orderFor(member(i))!.job)).toEqual(['take', 'take']);
  });
  it('keep the same jobs from one moment to the next', { timeout: 30000 }, () => {
    const w = flags(10),
      bots: Bot[] = [],
      styles = dealStyles(10, 2);
    for (let i = 0; i < 10; i++) bots.push(new Bot(i, SKILLS.hard, i + 1, bots, styles[i]));
    let asked = 0,
      changed = 0;
    const had = Array<string>(10).fill('');
    for (let t = 0; t < HZ * 60 && w.phase !== 'matchOver'; t++) {
      w.step(bots.map(b => b.update(w, DT)));
      w.events = [];
      if (t % HZ) continue;
      w.players.forEach((p, i) => {
        if (!p.alive) return void (had[i] = '');
        const o = squadFor(w, p.team).orderFor({ id: i, wits: 0.95, patient: styles[i].patient });
        if (!o) return;
        if (had[i]) asked++;
        if (had[i] && had[i] !== o.job) changed++;
        had[i] = o.job;
      });
    }
    console.log(`changed jobs ${changed} times in ${asked} seconds`);
    expect(asked).toBeGreaterThan(200);
    expect(changed / asked).toBeLessThan(0.25);
  });
  it('sit on a lead and throw everything in when behind', () => {
    const push = (mine: number, theirs: number) => {
      const w = flags(6);
      w.points = [mine, theirs];
      const s = squadFor(w, 0);
      for (const i of [0, 1, 2]) s.orderFor(member(i));
      return s.push;
    };
    expect(push(4, 0)).toBeLessThan(push(0, 0));
    expect(push(0, 4)).toBeGreaterThan(push(0, 0));
  });
  it('cut off a thief ahead of them, not behind', () => {
    const at = headOff(v3(10, 0, 0), v3(0, 0, -15), v3(0, 0, 15));
    expect(at.z).toBeGreaterThan(-12);
    expect(at.z).toBeLessThan(15);
  });
});

describe('plans', () => {
  it('differ by style and skill: the patient wait, the bold go in, and easy bots keep it simple', () => {
    const tally = (style: keyof typeof STYLES, skill: keyof typeof SKILLS) => {
      const n = { push: 0, flank: 0, hold: 0, search: 0 };
      for (let seed = 1; seed <= 6; seed++) {
        const w = new World(seed, { arena: MAPS.foundry }),
          bots = [0, 1].map(i => new Bot(i, SKILLS[skill], seed * 2 + i, [], STYLES[style]));
        let last: object | null = null;
        for (let t = 0; t < HZ * 60; t++) {
          w.step(bots.map(b => b.update(w, DT)));
          w.events = [];
          const p = bots[0].play;
          if (p && p !== last) n[p.kind]++;
          last = p;
        }
      }
      return { ...n, waits: n.hold / (n.push + n.flank + n.hold) };
    };
    const calm = tally('marksman', 'hard'),
      bold = tally('rusher', 'hard'),
      easy = tally('marksman', 'easy');
    console.log('plans', JSON.stringify({ calm, bold, easy }));
    expect(calm.waits).toBeGreaterThan(bold.waits);
    expect(calm.waits).toBeGreaterThan(easy.waits);
    expect(bold.push + bold.flank).toBeGreaterThan(5);
  }, 60000);
});
