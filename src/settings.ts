import { type Hat, HAT_COLORS, HAT_WAYS, type HatColor, type HatWay, HATS } from './hats';
import { SKILLS } from './ai/bot';
import { type Binds, restore, type Toggle, TOGGLES } from './binds';

export type MatchMode = 'duel' | 'ffa' | 'teams';
export interface Settings {
  name: string; // shown to others online, empty until chosen
  mode: MatchMode;
  quick: MatchMode; // what Quick match looks for
  map: 'foundry' | 'new'; // duels only: bigger lobbies always get a new map
  ffa: number; // players
  teams: number;
  team: number; // players in each
  rounds: number; // to win a duel
  teamRounds: number;
  goal: 'rounds' | 'kills' | 'point'; // what teams play for
  teamKills: number;
  lives: number; // each, 0 is no limit
  teamPoints: number;
  stay: number; // seconds the point stays put
  teamRespawn: number;
  teamMinutes: number;
  kills: number; // to win a free-for-all
  respawn: number; // seconds
  minutes: number; // 0 is no limit
  skill: keyof typeof SKILLS;
  sensitivity: number;
  aimSensitivity: number;
  invert: boolean;
  pistolWhenOut: boolean;
  volume: number;
  shake: number;
  voice: boolean; // hear people near you online, and be heard
  mic: 'hold' | 'always';
  voiceVolume: number;
  quality: 'auto' | 'high' | 'fast';
  perf: boolean;
  hat: Hat;
  hatColor: HatColor;
  hatWay: HatWay;
  binds: Binds;
  toggles: Record<Toggle, boolean>;
}
export const CHOICES = {
  mode: ['duel', 'ffa', 'teams'],
  quick: ['duel', 'ffa', 'teams'],
  map: ['foundry', 'new'],
  ffa: [4, 6, 8, 10],
  teams: [2, 3, 4],
  team: [2, 3, 4, 5],
  rounds: [2, 3, 4, 5, 7],
  teamRounds: [2, 3, 4, 5, 7],
  goal: ['rounds', 'kills', 'point'],
  teamKills: [10, 20, 30, 50, 75],
  lives: [1, 2, 3, 5, 0],
  teamPoints: [60, 100, 150, 200],
  stay: [30, 45, 60],
  teamRespawn: [3, 5, 8],
  teamMinutes: [5, 10, 15, 0],
  kills: [5, 10, 15, 20, 30],
  respawn: [3, 5, 8],
  minutes: [5, 10, 15, 0],
  skill: ['easy', 'normal', 'hard'],
  quality: ['auto', 'high', 'fast'],
  mic: ['hold', 'always'],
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
} as const;

/** Anything missing, out of range or damaged falls back to its default. */
export function load(raw: string | null, calm: boolean): Settings {
  const s: Settings = {
    name: '',
    mode: 'duel',
    quick: 'ffa',
    map: 'foundry',
    ffa: 6,
    teams: 2,
    team: 3,
    rounds: 4,
    teamRounds: 3,
    goal: 'rounds',
    teamKills: 20,
    lives: 0,
    teamPoints: 100,
    stay: 45,
    teamRespawn: 5,
    teamMinutes: 10,
    kills: 10,
    respawn: 5,
    minutes: 10,
    skill: 'normal',
    sensitivity: 1,
    aimSensitivity: 1,
    invert: false,
    pistolWhenOut: true,
    volume: 0.7,
    shake: calm ? 0 : 1,
    voice: true,
    mic: 'hold',
    voiceVolume: 0.8,
    quality: 'auto',
    perf: false,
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
  for (const k of ['invert', 'pistolWhenOut', 'perf', 'voice'])
    if (typeof from[k] === 'boolean') out[k] = from[k];
  if (typeof from.name === 'string') s.name = from.name.slice(0, 16);
  s.binds = restore(from.binds);
  const t = from.toggles as Record<string, unknown> | undefined;
  for (const k of TOGGLES) s.toggles[k] = t?.[k] === true;
  return s;
}
