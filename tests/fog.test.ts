import { describe, expect, it } from 'vitest';
import { Bot, SKILLS } from '../src/ai/bot';
import { matchRules, matchOptions } from '../src/net/protocol';
import { load } from '../src/settings';
import { FOUNDRY, mk } from '../src/sim/arena';
import { DT, FOG, HZ } from '../src/sim/config';
import { generate } from '../src/sim/mapgen';
import { v3 } from '../src/sim/math';
import { emptyInput, World, type WorldOptions } from '../src/sim/world';

const floor = mk('floor', 0, -1, 0, 120, 1, 120),
  wall = mk('block', 0, 0, -5, 6, 3, 1),
  low = mk('block', 0, 0, -5, 6, 1, 1);
/** You at the middle facing someone `gap` metres off. */
function pair(gap: number, boxes = [floor], o: WorldOptions = {}) {
  const w = new World(1, { fog: true, arena: { ...FOUNDRY, half: 60, tiles: undefined, boxes }, ...o });
  w.players.forEach((p, i) => (p.pos = v3(i * 0.01, 0, i ? -gap : 0)));
  return w;
}
const sees = (w: World, a = 0, b = 1) => w.spotted([w.players[a]], w.players[b]);

describe('fog of war', () => {
  it('hides whoever is too far off, and nobody without it', () => {
    expect(sees(pair(FOG.far - 1))).toBe(true);
    expect(sees(pair(FOG.far + 1))).toBe(false);
    expect(sees(pair(FOG.far + 1, [floor], { fog: false }))).toBe(true);
  });
  it('hides whoever is behind something, but not over it', () => {
    expect(sees(pair(10, [floor, wall]))).toBe(false);
    expect(sees(pair(10, [floor, low]))).toBe(true);
    const w = pair(6, [floor, mk('block', 0, 0, -5, 6, 1.4, 1)]);
    w.players[1].height = 1.1;
    expect(sees(w)).toBe(false);
  });
  it('lifts for a moment round whoever fires, though not through walls', () => {
    for (const [boxes, shown] of [
      [[floor], true],
      [[floor, wall], false],
    ] as const) {
      const w = pair(FOG.far + 15, [...boxes]);
      w.players[1].sinceShot = 0;
      expect(sees(w)).toBe(shown);
      w.players[1].sinceShot = FOG.shown + 0.1;
      expect(sees(w)).toBe(false);
    }
  });
  it('goes by what stood at the time, for a replay', () => {
    const w = pair(10, [floor, wall]),
      [a, b] = w.players;
    const then = Object.create(w, { boxes: { value: [floor] } }) as World;
    expect(then.spotted([a], b)).toBe(true);
    expect(w.spotted([a], b)).toBe(false);
  });
  it('reaches further down the scope of a sniper, and of nothing else', () => {
    const w = pair(FOG.scope - 1),
      me = w.players[0];
    me.ads = true;
    expect(sees(w)).toBe(false);
    me.weapon = 'sniper';
    expect(sees(w)).toBe(true);
  });
  it('shows you what a teammate sees, and who has a flag', () => {
    const arena = { ...generate(3, { players: 4, teams: 2 }), boxes: [floor] },
      w = new World(1, { fog: true, players: 4, teams: 2, rules: 'flag', arena });
    [v3(0, 0, 50), v3(0, 0, -5), v3(0, 0, -12), v3(0, 0, -50)].forEach((at, i) => (w.players[i].pos = at));
    const mine = w.players.slice(0, 2);
    expect(w.spotted([mine[0]], w.players[2])).toBe(false);
    expect(w.spotted(mine, w.players[2])).toBe(true);
    expect(w.spotted(mine, w.players[3])).toBe(false);
    w.flags[0].by = 3;
    expect(w.spotted(mine, w.players[3])).toBe(true);
  });
  it('is a rule of the match, off unless asked for', () => {
    const usual = matchOptions(load(null, false));
    expect(matchRules(usual).rules.fog).toBe(false);
    expect(matchRules({ ...usual, fog: 'on' }).rules.fog).toBe(true);
  });
  it('is as thick for bots: they only open fire on what they could see', () => {
    const fired = (gap: number) => {
      const w = pair(gap),
        bot = new Bot(0, SKILLS.hard, 3);
      w.phase = 'live';
      w.players[0].yaw = 0;
      for (let t = 0; t < 2 * HZ; t++) {
        // Held in place, so it can't just walk up.
        w.players[0].pos = v3();
        w.players[1].pos = v3(0, 0, -gap);
        w.step([bot.update(w, DT), emptyInput()]);
        if (w.events.some(e => e.t === 'shot')) return true;
        w.events = [];
      }
      return false;
    };
    expect(fired(FOG.far - 4)).toBe(true);
    expect(fired(FOG.far + 6)).toBe(false);
  });
});
