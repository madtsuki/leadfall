import { breaks, goalOf, mapOf, type MatchOptions, matchRules } from './net/protocol';
import { CHOICES, EXTRAS, type Game } from './settings';
import type { MapId } from './sim/maps';

export { type Game, GAMES } from './settings';

export const gameOf = (s: MatchOptions): Game => (s.mode === 'teams' ? (goalOf(s) as Game) : s.mode);

/** Breakfloor is always played in rounds, so only games that can be have it. */
const canBreak = (g: Game) => g === 'duel' || g === 'ffa' || g === 'rounds';

/** What has to change to play this. A map that doesn't go with it makes way for the one made for it. */
export function toGame(s: MatchOptions, g: Game): Partial<MatchOptions> {
  if (g === 'duel' || g === 'ffa') return { mode: g };
  return { mode: 'teams', goal: g, field: s.field === 'breakfloor' && !canBreak(g) ? 'made' : s.field };
}

/** One map to choose. `map` is null for one that is built on the spot. */
export interface Place {
  value: string;
  map: MapId | null;
  /** What choosing it changes. */
  set: Partial<MatchOptions>;
}
/** Every map there is for this game at this size, and nothing that can't be played. */
export function places(s: MatchOptions): Place[] {
  if (s.mode === 'duel')
    return CHOICES.map.map(map => ({ value: map, map: mapOf({ ...s, map }), set: { map } }));
  const g = gameOf(s),
    // Breakfloor may be covering up another goal from before. Leaving it must not bring that back.
    goal = g === 'duel' || g === 'ffa' ? s.goal : g;
  return CHOICES.field
    .filter(f => f !== 'breakfloor' || canBreak(g))
    .map(field => ({ value: field, map: mapOf({ ...s, goal, field }), set: { field, goal } }))
    .filter(p => p.map || p.value === 'new');
}
/** The one these settings end up on. */
export function placeOf(s: MatchOptions): Place {
  const list = places(s),
    now = s.mode === 'duel' ? s.map : s.field;
  return list.find(p => p.value === now) ?? list[list.length - 1];
}

/** The rules you can change for this game. What can't matter is left out. */
export function dials(s: MatchOptions): (keyof MatchOptions & keyof typeof CHOICES)[] {
  if (s.mode === 'duel') return ['rounds', ...EXTRAS];
  if (breaks(s)) return ['teamRounds', ...EXTRAS];
  if (s.mode === 'ffa') return ['kills', 'minutes', 'respawn', ...EXTRAS];
  switch (s.goal) {
    case 'rounds':
      return ['teamRounds', ...EXTRAS];
    // With one life nobody comes back. Last, so its leaving moves nothing.
    case 'kills':
      return [
        'teamKills',
        'teamMinutes',
        ...EXTRAS,
        'lives',
        ...(s.lives === 1 ? [] : (['teamRespawn'] as const)),
      ];
    case 'point':
      return ['teamPoints', 'stay', 'teamMinutes', 'teamRespawn', ...EXTRAS];
    case 'domination':
      return ['teamHold', 'teamMinutes', 'teamRespawn', ...EXTRAS];
    case 'flag':
      return ['teamFlags', 'teamMinutes', 'teamRespawn', ...EXTRAS];
  }
}

/** Which of the texts under `always` hold, whatever the rules are set to. */
export function always(s: MatchOptions): string[] {
  const g = gameOf(s),
    out: string[] = [];
  if (breaks(s)) out.push('floor', 'noReturn');
  else if (goalOf(s) === 'rounds') out.push('noReturn');
  if (g === 'ffa' && !breaks(s)) out.push('anywhere');
  if (g === 'kills') out.push('teamScore', ...(s.lives ? ['lastLives'] : []));
  if (g === 'point') out.push(s.teams > 2 ? 'pointMost' : 'pointAlone', 'pointNext');
  if (g === 'domination') out.push('postKept', 'postAlone', 'postScore');
  if (g === 'flag') out.push('flagHome', 'flagBack', 'flagSeen');
  if (s.fog === 'on') out.push('fogScope');
  if (s.nightfall === 'on') out.push('nightClock', 'nightLight');
  if (s.mode === 'teams' && (s.fog === 'on' || s.nightfall === 'on')) out.push('sightTeam');
  if (s.alloys === 'on') {
    out.push('alloysOre');
    // What else pays, only where there is such a thing.
    if (g === 'point') out.push('alloysPoint');
    if (g === 'domination') out.push('alloysPosts');
    if (g === 'flag') out.push('alloysFlags');
    out.push('alloysKeep', 'alloysOne');
  }
  return out;
}

/** Which rules are on top of the game. */
export const extrasOf = (s: MatchOptions) => EXTRAS.filter(e => s[e] === 'on');

/** What tells one lobby's built map from another's. */
export const lobbyKey = (s: MatchOptions) => {
  const { players, teams } = matchRules(s);
  return `${players}/${s.mode === 'ffa' ? 0 : teams}`;
};
