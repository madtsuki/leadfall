import { describe, expect, it } from 'vitest';
import { CROUCH_SPREAD, DT, HEAT, HZ, LEAD, MOVE, WEAPONS } from '../src/sim/config';
import { Bot, SKILLS } from '../src/ai/bot';
import { type Box, FOUNDRY, isFree, mk, overlaps, raycast, turned } from '../src/sim/arena';
import { navFor } from '../src/ai/nav';
import { add, dirFrom, norm, sub, v3 } from '../src/sim/math';
import { emptyInput, headOf, type Input, rayPlayer, slimOf, World } from '../src/sim/world';

const idle = emptyInput;
/** An empty floor with only these boxes on it. */
const yard = (...boxes: Box[]) =>
  live(1, { ...FOUNDRY, boxes: [...FOUNDRY.boxes.filter(b => b.kind === 'floor'), ...boxes] });
function live(seed = 1, arena = FOUNDRY) {
  const w = new World(seed, { arena });
  while (w.phase === 'countdown') w.step([idle(), idle()]);
  return w;
}
const run = (w: World, secs: number, f: Partial<Input> | ((i: number) => Partial<Input>)) => {
  for (let i = 0; i < secs * HZ; i++)
    w.step([{ ...idle(), ...(typeof f === 'function' ? f(i) : f) }, idle()]);
};
const place = (w: World, id: number, x: number, y: number, z: number) => {
  w.players[id].pos = v3(x, y, z);
  w.players[id].prev = v3(x, y, z);
};

describe('movement', () => {
  it('walks up the stairs to the centre platform', () => {
    const w = live();
    place(w, 0, -2, 0, 10);
    run(w, 1.4, { mz: 1 });
    expect(w.players[0].pos.y).toBeCloseTo(2.4);
  });
  it('stays grounded walking down the stairs', () => {
    const w = live();
    place(w, 0, -2, 2.4, 3);
    let air = 0;
    for (let i = 0; i < 140; i++) {
      w.step([{ ...idle(), mz: -1 }, idle()]);
      if (!w.players[0].grounded) air++;
    }
    expect(w.players[0].pos.y).toBeCloseTo(0);
    expect(air).toBeLessThan(4);
  });
  it('mantles a 2.4 m platform from a jump', () => {
    const w = live();
    place(w, 0, 3.4, 0, 6);
    place(w, 0, 6, 0, 0.6);
    run(w, 1.2, i => ({ mz: 1, yaw: Math.PI / 2, jump: i > 10 && i < 40 }));
    expect(w.players[0].pos.y).toBeCloseTo(2.4);
  });
  it('slides faster than it sprints, then slows', () => {
    const w = live();
    place(w, 0, -20, 0, 20);
    run(w, 0.6, { mz: 1, sprint: true });
    const sprint = -w.players[0].vel.z;
    run(w, 0.05, { mz: 1, sprint: true, crouch: true });
    expect(w.players[0].sliding).toBe(true);
    expect(-w.players[0].vel.z).toBeGreaterThan(sprint + 1);
  });
  const slide = (more: Partial<ReturnType<typeof idle>>) => {
    const w = yard();
    place(w, 0, 0, 0, 20);
    run(w, 0.5, { mz: 1, sprint: true });
    const from = { ...w.players[0].pos };
    let t = 0;
    do {
      w.step([{ ...idle(), mz: 1, sprint: true, crouch: true, ...more }, idle()]);
      t += DT;
    } while (w.players[0].sliding && t < 3);
    const p = w.players[0];
    return { t, far: Math.hypot(p.pos.x - from.x, p.pos.z - from.z), side: p.pos.x - from.x };
  };
  it('slides about 6 m, bends when steered and stops short when pulled back', () => {
    const straight = slide({}),
      bent = slide({ mz: 0, mx: 1 }),
      braked = slide({ mz: -1 });
    console.log('slide', JSON.stringify({ straight, bent, braked }));
    expect(straight.far).toBeGreaterThan(5);
    expect(straight.far).toBeLessThan(6.6);
    expect(straight.t).toBeLessThan(0.95);
    expect(bent.side).toBeGreaterThan(1.5);
    expect(bent.far).toBeLessThan(straight.far + 0.2);
    expect(braked.far).toBeLessThan(straight.far * 0.7);
  });
  it('climbs to platform height from the floor, but not up a tall block', () => {
    const top = (h: number, under = 0) => {
      const w = yard(mk('block', 0, 0, 0, 4, h, 4), ...(under ? [mk('block', 0, 0, 3.5, 4, under, 3)] : []));
      place(w, 0, 0, under, under ? 4 : 5);
      let best = 0;
      run(w, 3, i => {
        if (w.players[0].grounded) best = Math.max(best, w.players[0].pos.y);
        return { mz: 1, sprint: true, jump: i % 90 > 20 && i % 90 < 60 };
      });
      return best;
    };
    expect(top(1.2)).toBeCloseTo(1.2);
    expect(top(2.4)).toBeCloseTo(2.4);
    expect(top(3.2)).toBeCloseTo(0);
    expect(top(3.2, 1.2)).toBeCloseTo(3.2);
  });
});

describe('climbing only when you mean to', () => {
  /** Roof 2.4 high, ending at z = 2, and a 1.2 m ledge beside the drop, a small gap away. */
  const roofs = () => yard(mk('block', 0, 0, 6, 4, 2.4, 8), mk('block', 0, 0, -1, 4, 1.2, 4));
  const climbs = (w: World, secs: number, f: Partial<Input> | ((i: number) => Partial<Input>)) => {
    let n = 0;
    for (let i = 0; i < secs * HZ; i++) {
      w.step([{ ...idle(), ...(typeof f === 'function' ? f(i) : f) }, idle()]);
      n += w.events.filter(e => e.t === 'mantle').length;
      w.events.length = 0;
    }
    return n;
  };
  it('falls past a ledge, unless jump is pressed on the way down', () => {
    const fall = (press: boolean) => {
      const w = roofs();
      // In the gap, already falling, pushing at the lower block.
      place(w, 0, 0, 1.1, 1.5);
      w.players[0].grounded = false;
      w.players[0].stoodAt = 2.4;
      w.players[0].vel = v3(0, -3, 0);
      w.players[0].airTime = 0.3;
      w.players[0].jumpBuf = -1;
      return [climbs(w, 0.6, i => ({ mz: 1, jump: press && i > 3 })), w.players[0].pos.y];
    };
    const past = fall(false),
      held = fall(true);
    expect(past[0]).toBe(0);
    expect(past[1]).toBeCloseTo(0);
    expect(held[0]).toBe(1);
    expect(held[1]).toBeCloseTo(1.2);
  });
  it('does not climb a wall you jump along', () => {
    const w = yard(mk('block', 2, 0, 0, 2, 1.2, 40));
    place(w, 0, 0.67, 0, 15);
    expect(climbs(w, 1.5, i => ({ mz: 1, mx: 0.3, sprint: true, jump: i % 60 > 5 }))).toBe(0);
  });
  it('steps onto an edge it lands just under, without a climb', () => {
    const w = yard(mk('block', 0, 0, 0, 4, 1.2, 4));
    place(w, 0, 0, 0.95, 2.5);
    w.players[0].grounded = false;
    w.players[0].vel = v3(0, -1, -5);
    expect(climbs(w, 0.2, { mz: 1 })).toBe(0);
    expect(w.players[0].pos.y).toBeCloseTo(1.2);
  });
  it('stays on top of a narrow block when you let go', () => {
    const w = yard(mk('block', 0, 0, 0, 4, 1.2, 1.2));
    place(w, 0, 0, 0, 1.6);
    run(w, 2, i => ({ mz: w.players[0].mantle || w.players[0].pos.y > 1 ? 0 : 1, jump: i > 5 && i < 40 }));
    expect(w.players[0].pos.y).toBeCloseTo(1.2);
  });
});

describe('responsiveness', () => {
  const time = (w: World, inp: Partial<Input>, done: () => boolean) => {
    let n = 0;
    while (!done() && n++ < HZ) w.step([{ ...idle(), ...inp }, idle()]);
    return (n / HZ) * 1000;
  };
  it('starts, stops, turns round and reaches a sprint almost at once', () => {
    const w = live(),
      p = w.players[0];
    place(w, 0, -20, 0, 10);
    const ms = {
      start: time(w, { mx: 1 }, () => p.vel.x > 5.5),
      reverse: time(w, { mx: -1 }, () => p.vel.x < -5.5),
      stop: time(w, {}, () => Math.abs(p.vel.x) < 0.1),
      sprint: time(w, { mz: 1, sprint: true }, () => p.vel.z < -8),
    };
    console.log('ms to respond', JSON.stringify(ms));
    expect(ms.start).toBeLessThan(60);
    expect(ms.stop).toBeLessThan(65);
    expect(ms.reverse).toBeLessThan(110);
    expect(ms.sprint).toBeLessThan(110);
  });
});

describe('sniper', () => {
  it('costs 100 to forge and 10 a shot, and a scoped headshot kills', () => {
    const w = live(),
      [a, b] = w.players;
    a.lead = 99;
    run(w, 0.1, i => ({ select: i === 0 ? 'sniper' : null }));
    expect(a.forge).toBeNull();
    a.lead = 150;
    run(w, 1.8, i => ({ select: i === 0 ? 'sniper' : null }));
    expect(a.weapon).toBe('sniper');
    expect(a.lead).toBe(50);
    place(w, 0, -22, 0, 21);
    place(w, 1, -22, 0, -1);
    run(w, 0.2, { ads: true, aim: headOf(b) });
    run(w, 0.1, i => ({ ads: true, aim: headOf(b), fire: i === 0 }));
    expect(a.lead).toBe(40);
    expect(b.alive).toBe(false);
  });
});

describe('cover', () => {
  // Every shooter position and every point of the body, standing shooter on the same level.
  const exposed = (crouch: boolean) => {
    const w = live(),
      [a, b] = w.players;
    // The 1.2 m block at (-7, 12): one metre deep, faces at z 11.5 and 12.5.
    place(w, 1, -7, 0, 12.5 + 0.33);
    for (let i = 0; i < 30; i++) w.step([idle(), { ...idle(), crouch }]);
    let seen = 0;
    for (let z = 11.1; z > 0; z -= 0.7)
      for (let x = -8.2; x <= -5.8; x += 0.4) {
        place(w, 0, x, 0, z);
        const o = w.shotOrigin(a);
        for (let y = 0; y <= 1.9; y += 0.04)
          for (let s = -0.3; s <= 0.3; s += 0.1) {
            const d = norm(sub(v3(b.pos.x + s, y, b.pos.z), o));
            const hit = rayPlayer(o, d, b),
              wall = raycast(w.boxes, o, d, 60);
            if (hit && (!wall || hit.t < wall.t)) seen++;
          }
      }
    return seen;
  };
  it('a crouched player behind a low wall cannot be hit from the same level', () => {
    expect(exposed(true)).toBe(0);
    expect(exposed(false)).toBeGreaterThan(100);
  });
});

describe('lead economy', () => {
  it('forges, spends ammo and digs half of the misses back', () => {
    const w = live();
    place(w, 0, 0, 0, 16); // facing the wall in front of spawn
    run(w, 1.7, i => ({ select: i === 0 ? 'smg' : null }));
    const p = w.players[0];
    expect(p.weapon).toBe('smg');
    expect(p.lead).toBe(60);
    run(w, 1, { fire: true, aim: v3(0, 1.2, 14.5) });
    const spent = 60 - p.lead;
    expect(spent).toBeGreaterThan(8);
    run(w, 3, { dig: true });
    expect(p.lead).toBeCloseTo(60 - spent / 2);
  });
  it('heals one HP per lead', () => {
    const w = live();
    w.players[0].hp = 50;
    run(w, 4, { heal: true });
    expect(w.players[0].hp).toBeCloseTo(100);
    expect(w.players[0].lead).toBeCloseTo(50);
  });
  it('refunds a cancelled forge and builds and mines a wall', () => {
    const w = live(),
      p = w.players[0];
    run(w, 0.5, i => ({ select: i === 0 || i === 10 ? 'smg' : null }));
    expect(p.lead).toBe(100);
    run(w, 0.1, i => ({ wall: i === 0 }));
    expect(w.walls.length).toBe(1);
    expect(p.lead).toBe(75);
    run(w, 1.2, { dig: true });
    expect(w.walls.length).toBe(0);
    expect(p.lead).toBeCloseTo(95);
  });
  it('a kill drops lead and scores the round', () => {
    const w = live(),
      [a, b] = w.players;
    place(w, 0, -20, 0, 20);
    place(w, 1, -20, 0, 15);
    for (let i = 0; i < 240 && b.alive; i++) {
      w.step([{ ...idle(), aim: add(w.shotOrigin(a), dirFrom(0, 0), 10), fire: i % 2 === 0 }, idle()]);
    }
    expect(b.alive).toBe(false);
    expect(w.wins).toEqual([1, 0]);
    expect(w.pickups.filter(p => p.pile < 0).length).toBeGreaterThan(5);
  });
});

describe('bot', () => {
  it('can path between spawns and onto the high ground', () => {
    expect(navFor(FOUNDRY).findPath(v3(0, 0, 19), v3(0, 0, -19), []).length).toBeGreaterThan(20);
    expect(navFor(FOUNDRY).findPath(v3(0, 0, 19), v3(21, 2.4, 4), []).length).toBeGreaterThan(20);
  });
  it.each([1, 2, 3, 4, 5, 6])('plays full matches without breaking the world (seed %i)', seed => {
    const w = new World(seed),
      a = new Bot(0, SKILLS.normal, seed),
      b = new Bot(1, SKILLS.hard, seed + 50);
    let t = 0,
      still = 0,
      worst = 0;
    const kinds: Record<string, number> = {};
    while (w.phase !== 'matchOver' && t < HZ * 900) {
      w.step([a.update(w, DT), b.update(w, DT)]);
      for (const e of w.events) kinds[e.t] = (kinds[e.t] ?? 0) + 1;
      w.events.length = 0;
      for (const p of w.players) {
        expect(Number.isFinite(p.pos.x + p.pos.y + p.pos.z + p.lead)).toBe(true);
        expect(p.lead).toBeGreaterThanOrEqual(-1e-6);
        if (p.alive && !p.mantle)
          expect(isFree(w.boxes, p.pos.x, p.pos.y + 0.01, p.pos.z, 0.3, p.height - 0.02)).toBe(true);
      }
      const p = w.players[1];
      still =
        w.phase === 'live' && p.alive && !p.healing && Math.hypot(p.vel.x, p.vel.z) < 0.3 ? still + 1 : 0;
      worst = Math.max(worst, still);
      t++;
    }
    console.log(
      `seed ${seed}: ${w.wins} in ${(t / HZ).toFixed(0)}s, longest idle ${(worst / HZ).toFixed(1)}s`,
      JSON.stringify(kinds),
    );
    expect(w.phase).toBe('matchOver');
  });
});

describe('determinism', () => {
  it('same seed and inputs give the same match', () => {
    const play = () => {
      const w = new World(9),
        a = new Bot(0, SKILLS.normal, 3),
        b = new Bot(1, SKILLS.normal, 4);
      for (let i = 0; i < 3600; i++) w.step([a.update(w, DT), b.update(w, DT)]);
      return JSON.stringify([w.players, w.slugs, w.pickups, w.wins]);
    };
    expect(play()).toBe(play());
  });
});

describe('bodies', () => {
  it('ease apart when they share a spot, even against a wall', () => {
    const w = live();
    const edge = FOUNDRY.half - 0.35;
    place(w, 0, edge, 0, 0);
    place(w, 1, edge, 0, 0.05);
    run(w, 0.5, {});
    const [a, b] = w.players;
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)).toBeGreaterThan(0.6);
    for (const p of [a, b]) expect(isFree(w.boxes, p.pos.x, p.pos.y + 0.01, p.pos.z, 0.3, 1.7)).toBe(true);
  });
});

describe('thinning', () => {
  const side = (w: World, off: number, y: number) => rayPlayer(v3(off, y, 10), v3(0, 0, -1), w.players[1]);
  it('narrows the body as health drops, by at most a quarter, and never the head', () => {
    const w = live(),
      q = w.players[1];
    place(w, 1, 0, 0, 0);
    expect(slimOf(100)).toBe(1);
    expect(slimOf(1)).toBeGreaterThan(0.75);
    const head = headOf(q).y;
    q.hp = 100;
    expect(side(w, 0.26, 1)).not.toBeNull();
    expect(side(w, 0.2, head)?.head).toBe(true);
    q.hp = 5;
    expect(side(w, 0.26, 1)).toBeNull();
    expect(side(w, 0.2, 1)).not.toBeNull();
    expect(side(w, 0.2, head)?.head).toBe(true);
  });
});

describe('gun heat', () => {
  const smg = () => {
    const w = live(),
      p = w.players[0];
    p.owned.add('smg');
    p.weapon = 'smg';
    p.lead = 500;
    place(w, 1, 15, 0, 15);
    return w;
  };
  it('leaves short bursts alone, loosens long ones, and never stops the gun', () => {
    const w = smg(),
      p = w.players[0];
    run(w, 0.6, { fire: true });
    expect(p.heat).toBeLessThan(HEAT.free);
    run(w, 4, { fire: true });
    expect(p.heat).toBeGreaterThan(0.95);
    expect(w.spreadOf(p)).toBeGreaterThan(WEAPONS.smg.spread + HEAT.spread * 0.9);
    const before = p.lead;
    run(w, 1, { fire: true });
    expect(before - p.lead).toBeGreaterThan(10);
  });
  it('cools quickly off the trigger, and only the SMG heats', () => {
    const w = smg(),
      p = w.players[0];
    run(w, 4, { fire: true });
    run(w, 1.3, {});
    expect(p.heat).toBeLessThan(HEAT.free);
    for (const g of ['pistol', 'shotgun', 'sniper'] as const) expect(WEAPONS[g].heat).toBe(0);
  });
});

describe('crouching', () => {
  it('steadies every gun once low, but a slide does not', () => {
    for (const g of ['pistol', 'smg', 'shotgun', 'sniper'] as const) {
      const w = live(),
        p = w.players[0];
      p.weapon = g;
      const up = w.spreadOf(p);
      run(w, 0.5, { crouch: true });
      expect(w.spreadOf(p)).toBeCloseTo(up * CROUCH_SPREAD, 5);
      run(w, 0.5, {});
      expect(w.spreadOf(p)).toBeCloseTo(up, 5);
    }
    const w = live(),
      p = w.players[0];
    place(w, 0, -20, 0, 20);
    run(w, 0.6, { mz: 1, sprint: true });
    run(w, 0.15, { mz: 1, sprint: true, crouch: true });
    expect(p.sliding).toBe(true);
    expect(w.spreadOf(p)).toBeGreaterThan(WEAPONS.pistol.spread);
  });
});

describe('match rules', () => {
  const fight = (o: ConstructorParameters<typeof World>[1], secs = 900) => {
    const w = new World(4, o),
      bots: Bot[] = [];
    w.players.forEach((_, i) => bots.push(new Bot(i, SKILLS.hard, i + 1, bots)));
    const waits: number[] = [],
      fell: Record<number, number> = {};
    while (w.phase !== 'matchOver' && w.time < secs) {
      w.step(bots.map(b => b.update(w, DT)));
      for (const e of w.events) {
        if (e.t === 'death') fell[e.p] = w.time;
        if (e.t === 'spawn' && e.p in fell) waits.push(w.time - fell[e.p]);
      }
      w.events = [];
    }
    return { w, waits };
  };
  it('free-for-all ends at the chosen kills and brings you back after the chosen wait', () => {
    const { w, waits } = fight({ rules: 'ffa', players: 4, target: 5, respawn: 8, time: 0 });
    expect(w.phase).toBe('matchOver');
    expect(Math.max(...w.kills)).toBe(5);
    expect(waits.length).toBeGreaterThan(0);
    for (const t of waits) expect(t).toBeCloseTo(8, 1);
  });
  it('free-for-all stops at its time limit unless the lead is shared', () => {
    const { w } = fight({ rules: 'ffa', players: 4, target: 99, time: 60 });
    expect(w.phase).toBe('matchOver');
    expect(w.time).toBeGreaterThan(59);
  });
  it('a duel ends at the chosen rounds', () => {
    const { w } = fight({ rounds: 2 });
    expect(Math.max(...w.wins)).toBe(2);
  });
});

describe('lead walls', () => {
  const ready = () => {
    const w = yard();
    w.players.forEach((p, i) => {
      p.lead = 200;
      p.pos = v3(0, 0, i ? -18 : 5);
    });
    return w;
  };
  const put = (w: World, yaw: number, o: Partial<Input> = {}) => {
    w.step([{ ...emptyInput(), yaw, wall: true, ...o }, emptyInput()]);
    return w.walls.at(-1)!;
  };
  it('face the way you look, whatever the angle', () => {
    for (const yaw of [0, 0.4, 0.8, 1.9, -2.6]) {
      const w = ready(),
        wall = put(w, yaw);
      expect(wall.yaw).toBeCloseTo(yaw);
      const p = w.players[0],
        look = v3(-Math.sin(yaw), 0, -Math.cos(yaw)),
        hit = raycast([wall.box], v3(p.pos.x, p.pos.y + 1, p.pos.z), look, 9)!;
      expect(hit.t).toBeCloseTo(LEAD.wallNear - 0.16, 1);
      expect(hit.normal.x * look.x + hit.normal.z * look.z).toBeCloseTo(-1);
    }
  });
  it('go where you point, within reach, and turn by eighths', () => {
    const w = ready(),
      p = w.players[0];
    const wall = put(w, 0, { wallAimed: true, wallTurn: 2, aim: v3(p.pos.x, 0, p.pos.z - 2.5) });
    expect(wall.box.turn!.z).toBeCloseTo(p.pos.z - 2.5, 1);
    expect(wall.yaw).toBeCloseTo(Math.PI / 2);
    const far = w.planWall(p, { wallAimed: true, wallTurn: 0, aim: v3(p.pos.x, 0, p.pos.z - 30) });
    expect(p.pos.z - far.box.turn!.z).toBeLessThanOrEqual(LEAD.wallFar + 0.01);
  });
  it('stop shots only as high as what is left of them', () => {
    const w = ready(),
      wall = put(w, 0.5),
      p = w.players[0],
      look = v3(-Math.sin(0.5), 0, -Math.cos(0.5)),
      over = () => !raycast([wall.box], v3(p.pos.x, p.pos.y + 1.5, p.pos.z), look, 5);
    expect(over()).toBe(false);
    for (let t = 0; t < LEAD.wallMineTime / 2; t += DT)
      w.step([{ ...emptyInput(), yaw: 0.5, dig: true }, emptyInput()]);
    expect(wall.mined).toBeGreaterThan(0.45);
    expect(over()).toBe(true);
    expect(raycast([wall.box], v3(p.pos.x, p.pos.y + 0.6, p.pos.z), look, 5)).not.toBeNull();
  });
  it('are never walked through, and let you glide along them', () => {
    for (const turn of [0.3, 0.7, 1.1]) {
      const w = ready(),
        p = w.players[0];
      put(w, 0);
      const wall = w.walls[0];
      w.boxes.pop();
      const box = turned(wall.box.turn!.x, 0, wall.box.turn!.z, 1.2, 1.9, 0.16, turn);
      Object.assign(wall, { box, yaw: turn });
      w.boxes.push(box);
      const x = p.pos.x;
      for (let t = 0; t < 0.5; t += DT) {
        w.step([{ ...emptyInput(), mz: 1 }, emptyInput()]);
        expect(overlaps(box, p.pos.x, p.pos.y, p.pos.z, MOVE.halfWidth, p.height, 0.01)).toBe(false);
      }
      expect(Math.abs(p.pos.x - x)).toBeGreaterThan(0.3);
    }
  });
});
