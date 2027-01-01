import { describe, expect, it } from 'vitest';
import en from '../data/strings/en.json';
import { always, dials, gameOf, GAMES, placeOf, places, toGame } from '../src/games';
import { breaks, goalOf, mapOf, type MatchOptions, matchOptions } from '../src/net/protocol';
import { CHOICES, load } from '../src/settings';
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

it('every hat has a name', () => {
  for (const h of HATS) expect((en.hats as Record<string, string>)[h]).toBeTruthy();
});
