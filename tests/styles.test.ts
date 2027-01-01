import { describe, expect, it } from 'vitest';
import { Bot, dealStyles, SKILLS, STYLES } from '../src/ai/bot';
import { DT, HZ } from '../src/sim/config';
import { dist } from '../src/sim/math';
import { World } from '../src/sim/world';

type Name = keyof typeof STYLES;
const NAMES = Object.keys(STYLES) as Name[];

/** Full duels between two styles, with what each did per minute alive. */
function duel(a: Name, b: Name, skill: keyof typeof SKILLS, seeds: number[]) {
  const s = [0, 1].map(() => ({ wins: 0, slides: 0, ducks: 0, walls: 0, gap: 0, shots: 0, t: 0, snipes: 0 }));
  for (const seed of seeds) {
    const w = new World(seed),
      bots = [a, b].map((n, i) => new Bot(i, SKILLS[skill], seed * 2 + i, [], STYLES[n]));
    const low = [false, false];
    for (let t = 0; w.phase !== 'matchOver' && t < HZ * 600; t++) {
      w.step(bots.map(q => q.update(w, DT)));
      for (const e of w.events) {
        if (e.t === 'slide') s[e.p].slides++;
        if (e.t === 'wall') s[e.p].walls++;
        if (e.t === 'shot') {
          s[e.p].shots++;
          s[e.p].gap += dist(w.players[0].pos, w.players[1].pos);
          if (w.players[e.p].weapon === 'sniper') s[e.p].snipes++;
        }
      }
      w.events.length = 0;
      w.players.forEach((p, i) => {
        if (w.phase === 'live') s[i].t += DT / 60;
        if (p.crouching && !low[i] && p.sinceShot < 0.5) s[i].ducks++;
        low[i] = p.crouching;
      });
    }
    s[0].wins += w.wins[0];
    s[1].wins += w.wins[1];
  }
  return s;
}

describe('bot styles', () => {
  it('deals every style before repeating one', () => {
    for (let seed = 1; seed < 20; seed++) expect(new Set(dealStyles(4, seed)).size).toBe(4);
    expect(dealStyles(9, 1)).toHaveLength(9);
  });

  it('play differently, and none is hopeless or unbeatable', () => {
    const sum = Object.fromEntries(
      NAMES.map(n => [
        n,
        { won: 0, played: 0, slides: 0, ducks: 0, walls: 0, gap: 0, shots: 0, t: 0, snipes: 0 },
      ]),
    );
    for (const a of NAMES)
      for (const b of NAMES) {
        if (a === b) continue;
        const r = duel(a, b, 'normal', [1, 2, 3, 4]);
        [a, b].forEach((n, i) => {
          const o = sum[n];
          o.won += r[i].wins;
          o.played += r[0].wins + r[1].wins;
          for (const k of ['slides', 'ducks', 'walls', 'gap', 'shots', 't', 'snipes'] as const)
            o[k] += r[i][k];
        });
      }
    const of = (n: Name) => {
      const o = sum[n];
      return {
        win: o.won / o.played,
        slides: o.slides / o.t,
        ducks: o.ducks / o.t,
        walls: o.walls / o.t,
        gap: o.gap / o.shots,
        snipes: o.snipes / o.t,
      };
    };
    for (const n of NAMES)
      console.log(
        n,
        Object.entries(of(n))
          .map(([k, v]) => `${k} ${v.toFixed(2)}`)
          .join(', '),
      );
    for (const n of NAMES) {
      expect(of(n).win).toBeGreaterThan(0.3);
      expect(of(n).win).toBeLessThan(0.7);
    }
    // About 2.25 m apart over many matches, but these few seeds alone give anything from 1.6 to 2.5.
    expect(of('rusher').gap).toBeLessThan(of('marksman').gap - 1.5);
    expect(of('rusher').slides).toBeGreaterThan(of('marksman').slides);
    expect(of('marksman').ducks).toBeGreaterThan(of('rusher').ducks);
    expect(of('builder').walls).toBeGreaterThan(of('rusher').walls);
    expect(of('marksman').snipes).toBeGreaterThan(0);
  }, 120000);

  it('use crouch shots and slides more the harder they are', () => {
    const rate = (k: keyof typeof SKILLS) => {
      const s = duel('skirmisher', 'marksman', k, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
        t = s[0].t + s[1].t;
      return { slides: (s[0].slides + s[1].slides) / t, ducks: (s[0].ducks + s[1].ducks) / t };
    };
    const [e, n, h] = (['easy', 'normal', 'hard'] as const).map(rate);
    console.log('a minute, easy to hard:', JSON.stringify([e, n, h]));
    for (const k of ['slides', 'ducks'] as const) {
      expect(n[k]).toBeGreaterThan(e[k] * 1.5);
      expect(h[k]).toBeGreaterThan(n[k] * 1.3);
    }
  }, 120000);
});
