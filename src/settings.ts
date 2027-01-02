import { type Hat, HAT_COLORS, HAT_WAYS, type HatColor, type HatWay, HATS } from './hats';
import { SKILLS } from './ai/bot';
import { type Binds, restore, type Toggle, TOGGLES } from './binds';

export type MatchMode = 'duel' | 'ffa' | 'teams';
export interface Settings {
  name: string; // shown to others online, empty until chosen
  mode: MatchMode;
  quick: Game[]; // what Quick match may pick from, in the order of GAMES
  twists: Twist[]; // rules a public match may bring along, in the order of TWISTS
  map: 'foundry' | 'anvil' | 'breakfloor' | 'new'; // for duels
  field: 'made' | 'breakfloor' | 'new'; // for everything else: the map made for that size, or a new one each time
  ffa: number; // players
  teams: number;
  team: number; // players in each
  rounds: number; // to win a duel
  teamRounds: number;
  goal: 'rounds' | 'kills' | 'point' | 'domination' | 'flag'; // what teams play for
  teamKills: number;
  lives: number; // each, 0 is no limit
  teamPoints: number;
  teamHold: number; // points in domination
  teamFlags: number; // to bring home
  stay: number; // seconds the point stays put
  teamRespawn: number;
  teamMinutes: number;
  kills: number; // to win a free-for-all
  respawn: number; // seconds
  minutes: number; // 0 is no limit
  skill: keyof typeof SKILLS;
  fog: 'off' | 'on'; // the fog of war
  nightfall: 'off' | 'on'; // it gets dark as the match goes on
  alloys: 'off' | 'on'; // kills and objectives buy upgrades
  sensitivity: number;
  aimSensitivity: number;
  invert: boolean;
  pistolWhenOut: boolean;
  dumpShare: number; // percent of your lead that one press dumps
  cross: 'full' | 'lines' | 'ring' | 'dot';
  crossColor: 'paper' | 'green' | 'cyan' | 'yellow' | 'pink';
  crossSize: number;
  fov: number; // degrees, top to bottom
  padLook: number; // controller turning speed
  taught: boolean; // has been shown the basics, or said no
  volume: number;
  shake: number;
  voice: boolean; // hear people near you online, and be heard
  mic: 'hold' | 'always';
  voiceVolume: number;
  quality: 'auto' | 'high' | 'fast';
  theme: 'light' | 'dark' | 'auto'; // auto goes by the device
  perf: PerfView;
  hat: Hat;
  hatColor: HatColor;
  hatWay: HatWay;
  binds: Binds;
  toggles: Record<Toggle, boolean>;
}
export const PERF_VIEWS = ['off', 'small', 'full'] as const;
export type PerfView = (typeof PERF_VIEWS)[number];
export const CHOICES = {
  mode: ['duel', 'ffa', 'teams'],
  map: ['foundry', 'anvil', 'breakfloor', 'new'],
  field: ['made', 'breakfloor', 'new'],
  ffa: [4, 6, 8, 10],
  teams: [2, 3, 4],
  team: [2, 3, 4, 5],
  rounds: [2, 3, 4, 5, 7],
  teamRounds: [2, 3, 4, 5, 7],
  goal: ['rounds', 'kills', 'domination', 'point', 'flag'],
  teamKills: [10, 20, 30, 50, 75],
  lives: [1, 2, 3, 5, 0],
  teamPoints: [60, 100, 150, 200],
  teamHold: [100, 200, 300, 500],
  teamFlags: [1, 3, 5, 7, 10],
  stay: [30, 45, 60],
  teamRespawn: [3, 5, 8],
  teamMinutes: [5, 10, 15, 0],
  kills: [5, 10, 15, 20, 30],
  respawn: [3, 5, 8],
  minutes: [5, 10, 15, 0],
  skill: ['easy', 'normal', 'hard'],
  fog: ['off', 'on'],
  nightfall: ['off', 'on'],
  alloys: ['off', 'on'],
  quality: ['auto', 'high', 'fast'],
  theme: ['light', 'dark', 'auto'],
  mic: ['hold', 'always'],
  perf: PERF_VIEWS,
  cross: ['full', 'lines', 'ring', 'dot'],
  crossColor: ['paper', 'green', 'cyan', 'yellow', 'pink'],
  hat: HATS,
  hatColor: HAT_COLORS,
  hatWay: HAT_WAYS,
} as const;
export const RANGES = {
  sensitivity: [0.1, 3],
  aimSensitivity: [0.2, 2],
  volume: [0, 1],
  shake: [0, 1],
  voiceVolume: [0, 1],
  crossSize: [0.6, 2],
  fov: [60, 90],
  padLook: [0.3, 2],
  dumpShare: [10, 100],
} as const;

/** What people choose between: a mode and, for teams, what it is played for, as one thing. */
export const GAMES = ['duel', 'ffa', ...CHOICES.goal] as const;
export type Game = (typeof GAMES)[number];
/** Only games there are, each once and always in the same order. */
export const readGames = (from: unknown): Game[] =>
  Array.isArray(from) ? GAMES.filter(g => from.includes(g)) : [];

/**
 * Rules that go on top of any game, each on or off. Menus, banners and the HUD all go by this list, so a new one only has
 * to be added here, and given its texts: `opt_`, `rule_` and a note.
 */
export const EXTRAS = ['fog', 'nightfall', 'alloys'] as const;
export type Extra = (typeof EXTRAS)[number];

/** Rules that a public match sometimes has on top of its game, unless somebody in it would rather not. */
export const TWISTS = ['fog', 'nightfall'] as const satisfies readonly Extra[];
export type Twist = (typeof TWISTS)[number];
/** The same as for games, but wanting none of them is fine. */
export const readTwists = (from: unknown): Twist[] =>
  Array.isArray(from) ? TWISTS.filter(t => from.includes(t)) : [];

/** Anything missing, out of range or damaged falls back to its default. */
export function load(raw: string | null, calm: boolean): Settings {
  const s: Settings = {
    name: '',
    mode: 'duel',
    quick: [...GAMES],
    twists: [...TWISTS],
    map: 'foundry',
    field: 'made',
    ffa: 6,
    teams: 2,
    team: 3,
    rounds: 4,
    teamRounds: 3,
    goal: 'rounds',
    teamKills: 20,
    lives: 0,
    teamPoints: 100,
    teamHold: 300,
    teamFlags: 5,
    stay: 45,
    teamRespawn: 5,
    teamMinutes: 10,
    kills: 10,
    respawn: 5,
    minutes: 10,
    skill: 'normal',
    fog: 'off',
    nightfall: 'off',
    alloys: 'off',
    sensitivity: 1,
    aimSensitivity: 1,
    invert: false,
    pistolWhenOut: true,
    dumpShare: 50,
    cross: 'full',
    crossColor: 'paper',
    crossSize: 1,
    fov: 74,
    padLook: 1,
    taught: false,
    volume: 0.7,
    shake: calm ? 0 : 1,
    voice: true,
    mic: 'hold',
    voiceVolume: 0.8,
    quality: 'auto',
    theme: 'light',
    perf: 'off',
    hat: 'none',
    hatColor: 'red',
    hatWay: 'front',
    binds: restore(null),
    toggles: { sprint: false, crouch: false, aim: false },
  };
  let from: Record<string, unknown> = {};
  try {
    from = JSON.parse(raw ?? '{}') ?? {};
  } catch {
    /* fresh start */
  }
  const out = s as unknown as Record<string, unknown>;
  for (const [k, list] of Object.entries(CHOICES))
    if ((list as readonly unknown[]).includes(from[k])) out[k] = from[k];
  for (const [k, [lo, hi]] of Object.entries(RANGES)) {
    const v = from[k];
    if (typeof v === 'number' && v >= lo && v <= hi) out[k] = v;
  }
  for (const k of ['invert', 'pistolWhenOut', 'voice', 'taught'])
    if (typeof from[k] === 'boolean') out[k] = from[k];
  // It used to be only on or off, and on was all of it.
  if (from.perf === true) s.perf = 'full';
  if (typeof from.name === 'string') s.name = from.name.slice(0, 16);
  const quick = readGames(from.quick);
  if (quick.length) s.quick = quick;
  if (Array.isArray(from.twists)) s.twists = readTwists(from.twists);
  s.binds = restore(from.binds);
  const t = from.toggles as Record<string, unknown> | undefined;
  for (const k of TOGGLES) s.toggles[k] = t?.[k] === true;
  return s;
}
