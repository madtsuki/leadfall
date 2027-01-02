import { describe, expect, it } from 'vitest';
import en from '../data/strings/en.json';
import { always, dials, extrasOf, gameOf, GAMES, placeOf, places, toGame } from '../src/games';
import { breaks, goalOf, mapOf, type MatchOptions, matchOptions, matchRules } from '../src/net/protocol';
import { ACTIONS } from '../src/binds';
import { canBuy } from '../src/alloysUi';
import { PAD, padActions } from '../src/pad';
import { CHOICES, EXTRAS, load } from '../src/settings';
import { World } from '../src/sim/world';
import { HATS } from '../src/hats';

const usual = matchOptions(load(null, false));
/** Every lobby the menu can describe. */
function* lobbies(): Generator<MatchOptions> {
  for (const mode of CHOICES.mode)
    for (const goal of CHOICES.goal)
      for (const field of CHOICES.field)
        for (const map of CHOICES.map)
          for (const teams of CHOICES.teams)
            for (const team of CHOICES.team) yield { ...usual, mode, goal, field, map, teams, team };
}

describe('games', () => {
  it('picking a game gives that game, whatever was picked before', () => {
    for (const s of lobbies())
      for (const g of GAMES) {
        const now = { ...s, ...toGame(s, g) };
        expect(gameOf(now)).toBe(g);
        if (g !== 'duel' && g !== 'ffa') expect(goalOf(now)).toBe(g);
      }
  });
  it('offers only maps that leave the game as it is, and shows the one that will be played', () => {
    for (const s of lobbies()) {
      const list = places(s);
      for (const p of list) {
        const now = { ...s, ...p.set };
        expect(gameOf(now)).toBe(gameOf(s));
        expect(mapOf(now)).toBe(p.map);
      }
      expect(list).toContainEqual(placeOf(s));
      expect(placeOf(s).map).toBe(mapOf(s));
    }
  });
  it('has a name, a note and a rule for everything it shows', () => {
    const text = en as unknown as Record<string, string>;
    for (const s of lobbies()) {
      expect(text[`game_${gameOf(s)}`]).toBeTruthy();
      expect(text[`goal_${gameOf(s)}`]).toBeTruthy();
      for (const p of places(s)) {
        expect(text[`map_${p.map && p.value !== 'breakfloor' ? p.map : p.value}`]).toBeTruthy();
        expect(text[`mapNote_${p.value}`]).toBeTruthy();
      }
      for (const d of dials(s)) expect(text[`opt_${d}`]).toBeTruthy();
      for (const a of always(s)) expect((en.always as Record<string, string>)[a]).toBeTruthy();
      if (breaks(s)) expect(always(s)).toContain('floor');
    }
  });
  it('leaves out the wait to come back when nobody does', () => {
    const s: MatchOptions = { ...usual, mode: 'teams', goal: 'kills' };
    expect(dials({ ...s, lives: 1 })).not.toContain('teamRespawn');
    expect(dials({ ...s, lives: 2 })).toContain('teamRespawn');
  });
});

describe('rules on top of a game', () => {
  it('can be set in every game, reach the match, and have all their texts', () => {
    const text = en as unknown as Record<string, string>;
    for (const e of EXTRAS) {
      expect(text[`opt_${e}`]).toBeTruthy();
      expect(text[`rule_${e}`]).toBeTruthy();
      for (const s of lobbies()) {
        expect(dials(s)).toContain(e);
        expect(extrasOf(s)).toEqual([]);
        const on = { ...s, [e]: 'on' };
        expect(extrasOf(on)).toEqual([e]);
        expect(always(on).length).toBeGreaterThan(always(s).length);
        for (const x of EXTRAS) expect(matchRules(on).rules[x]).toBe(x === e);
      }
    }
  });
  it('say what holds only where it does', () => {
    for (const s of lobbies()) {
      expect(always(s).some(a => a.startsWith('alloys'))).toBe(false);
      const on = always({ ...s, alloys: 'on', nightfall: 'on' }),
        g = gameOf(s);
      expect(on.includes('alloysPoint')).toBe(g === 'point');
      expect(on.includes('alloysPosts')).toBe(g === 'domination');
      expect(on.includes('alloysFlags')).toBe(g === 'flag');
      expect(on.includes('sightTeam')).toBe(s.mode === 'teams');
      for (const a of on) expect((en.always as Record<string, string>)[a]).toBeTruthy();
    }
  });
  it('offer alloys only in a match that has them, and not once it is over', () => {
    const rich = (alloys: boolean) => {
      const w = new World(1, { alloys });
      w.ore[0] = 9999;
      return w;
    };
    expect(canBuy(rich(false))).toBe(false);
    const w = rich(true);
    expect(canBuy(w)).toBe(true);
    w.phase = 'matchOver';
    expect(canBuy(w)).toBe(false);
    expect(canBuy(new World(1, { rules: 'practice', alloys: true }))).toBe(false);
  });
});

it('the controller list has everything a button does', () => {
  const list = padActions();
  for (const a of Object.values(PAD)) expect(list).toContain(a);
  for (const a of ['alloys', 'emote', 'melt', 'dump', 'skip'] as const) expect(list).toContain(a);
  for (const a of list) expect(ACTIONS).toContain(a);
});

it('every hat has a name', () => {
  for (const h of HATS) expect((en.hats as Record<string, string>)[h]).toBeTruthy();
});
