import { breakfloorFor, madeFor, type MapId } from '../sim/maps';
import { HAT_COLORS, HAT_WAYS, HATS } from '../hats';
import { CHOICES, type Game, type MatchMode, type Settings, type Twist } from '../settings';
import type { Recap } from '../sim/recap';
import type { Stats } from '../sim/stats';
import type { WorldOptions } from '../sim/world';
import type { Start } from './host';
import type { About, Clip } from './reel';

/** Goes up whenever the game and the server would no longer understand each other. */
export const VERSION = 19;
/** Marks a packed message among the game's own. Matches are numbered 0 to 14, so no snapshot starts this way. */
export const PACKED = 0xff;
/** WebSocket connections each player uses, so a lost packet holds up only some of the traffic. */
export const LANES = 6;
/** How long the next public match waits after the last, in seconds: the play of the game, and time to read the results. */
export const BREAK = 20;
/** The most people who can go into a public match together: one side of it. */
export const PARTY = 4;

const SHARED = [
  'mode',
  'map',
  'field',
  'ffa',
  'teams',
  'team',
  'rounds',
  'teamRounds',
  'goal',
  'teamKills',
  'lives',
  'teamPoints',
  'teamHold',
  'teamFlags',
  'stay',
  'teamRespawn',
  'teamMinutes',
  'kills',
  'respawn',
  'minutes',
  'skill',
  'fog',
  'nightfall',
  'alloys',
] as const;
/** The settings that decide what a match is like. */
export type MatchOptions = Pick<Settings, (typeof SHARED)[number]>;
export const matchOptions = (s: MatchOptions): MatchOptions =>
  Object.fromEntries(SHARED.map(k => [k, s[k]])) as unknown as MatchOptions;
/** Only known settings with allowed values get through. */
export function readOptions(from: unknown, now: MatchOptions): MatchOptions {
  const out = matchOptions(now) as unknown as Record<string, unknown>,
    f = (from && typeof from === 'object' ? from : {}) as Record<string, unknown>;
  for (const k of SHARED) if ((CHOICES[k] as readonly unknown[]).includes(f[k])) out[k] = f[k];
  return out as unknown as MatchOptions;
}

const SIDES = { mode: 'teams', teams: 2, team: PARTY } as const;
/**
 * What Quick match plays, on top of the usual settings. All but the duel have the same number of places, so a public
 * room can go from one to another and keep everyone.
 */
export const QUICK: Record<Game, Partial<MatchOptions>> = {
  duel: { mode: 'duel' },
  ffa: { mode: 'ffa', ffa: SIDES.teams * SIDES.team, kills: 15 },
  rounds: { ...SIDES, goal: 'rounds' },
  kills: { ...SIDES, goal: 'kills', teamKills: 30 },
  point: { ...SIDES, goal: 'point' },
  domination: { ...SIDES, goal: 'domination' },
  flag: { ...SIDES, goal: 'flag' },
};

/** One public match in this many has a rule on top, one of TWISTS. */
export const TWIST_EVERY = 3;

/** Whether the floor breaks. That is always played in rounds with one life each, whatever the mode. */
export const breaks = (s: MatchOptions) => (s.mode === 'duel' ? s.map : s.field) === 'breakfloor';
/** What a match is played for. */
export const goalOf = (s: MatchOptions) =>
  s.mode === 'duel' || breaks(s) ? 'rounds' : s.mode === 'ffa' ? 'ffa' : s.goal;

/** How many play, in how many teams, and by which rules. */
export function matchRules(s: MatchOptions): { players: number; teams: number; rules: WorldOptions } {
  const m: MatchMode = s.mode,
    players = m === 'duel' ? 2 : m === 'ffa' ? s.ffa : s.team * s.teams,
    teams = m === 'teams' ? s.teams : m === 'ffa' ? players : 2;
  return {
    players,
    teams,
    rules: {
      rules: goalOf(s),
      players,
      teams,
      rounds: m === 'duel' ? s.rounds : s.teamRounds,
      target:
        m === 'ffa'
          ? s.kills
          : {
              point: s.teamPoints,
              domination: s.teamHold,
              flag: s.teamFlags,
              kills: s.teamKills,
              rounds: undefined,
            }[s.goal],
      respawn: m === 'ffa' ? s.respawn : s.teamRespawn,
      time: (m === 'ffa' ? s.minutes : s.teamMinutes) * 60,
      lives: s.lives,
      stay: s.stay,
      fog: s.fog === 'on',
      nightfall: s.nightfall === 'on',
      alloys: s.alloys === 'on',
    },
  };
}

/** The hand-made map these settings ask for, or null for one that has yet to be built. */
export function mapOf(s: MatchOptions): MapId | null {
  const { players, teams } = matchRules(s);
  if (breaks(s)) return breakfloorFor(players, s.mode === 'ffa' ? 0 : teams);
  if (s.mode === 'duel') return s.map === 'new' ? null : s.map;
  return s.field === 'new' ? null : madeFor(players, s.mode === 'ffa' ? 0 : teams, goalOf(s) === 'flag');
}

export type Look = Pick<Settings, 'hat' | 'hatColor' | 'hatWay'>;
export const readLook = (f: Record<string, unknown> | undefined): Look => {
  const pick = <T extends string>(list: readonly T[], v: unknown) =>
    list.includes(v as T) ? (v as T) : list[0];
  return {
    hat: pick(HATS, f?.hat),
    hatColor: pick(HAT_COLORS, f?.hatColor),
    hatWay: pick(HAT_WAYS, f?.hatWay),
  };
};
/** Letters, numbers and simple marks in any language, never markup. */
export const cleanName = (v: unknown) =>
  (typeof v === 'string' ? v : '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N} ._'-]/gu, '')
    .replace(/\p{M}{3,}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 16)
    .trim();
/** The longest thing that can be said in the text chat. */
export const MAX_CHAT = 120;
/** One line of anything people write, without hidden characters or marks piled up high. */
export const cleanChat = (v: unknown) =>
  [
    ...(typeof v === 'string' ? v.slice(0, 1000) : '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .replace(/\p{C}/gu, '')
      .replace(/\p{M}{3,}/gu, '')
      .trim(),
  ]
    .slice(0, MAX_CHAT)
    .join('')
    .trim();
/** No letters that look like others. */
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const cleanCode = (v: unknown) =>
  (typeof v === 'string' ? v : '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);

/** Who sits where in a match, by the server's numbering. No name means a bot. */
export interface Seated {
  id: number; // the same person across matches in a room, -1 for a bot
  name: string | null;
  look: Look | null;
}
export interface RoomState {
  code: string;
  open: boolean; // anyone may be dropped in by Quick match. Otherwise it is a party's own room
  phase: 'lobby' | 'building' | 'playing' | 'results';
  you: number;
  host: number;
  /** In a party's room, everyone in the party. `out` is off in a public match, `mate` is in your party. */
  players: { id: number; name: string; team: number; here: boolean; out: boolean; mate: boolean }[];
  options: MatchOptions;
  find: boolean; // the party means to look for a public match, not play by itself
  games: Game[]; // which public games the party would play
  twists: Twist[]; // and which rules may come with them
  lead: boolean; // you lead the party you are in
  party: boolean; // you are in one, whichever room this is
  waits: boolean; // you follow your party into its match as soon as there is a place
  /** A public duel is on, which nobody can follow into: whoever is in it comes back to the party afterwards. */
  home?: boolean;
  next: number; // seconds until the next public match, or 0
}
export type Problem =
  | 'version'
  | 'notFound'
  | 'full'
  | 'busy'
  | 'tooSmall'
  | 'buildFailed'
  | 'replaced'
  | 'name'
  | 'restarting'
  | 'restarted'
  | 'partyBig'
  | 'partyDuel';

export type ToServer =
  | {
      t: 'hello';
      v: number;
      name: string;
      look: Look;
      token?: string;
      rtc: boolean;
      trace?: Record<string, string>;
    }
  | { t: 'quick'; games: Game[]; twists?: Twist[] } // the whole party goes, if its leader asks
  | { t: 'create'; options: MatchOptions; games?: Game[]; twists?: Twist[] }
  | { t: 'aim'; find?: boolean; games?: Game[]; twists?: Twist[] } // what the party is about to do
  | { t: 'back' } // from a public match to the party's room, with everyone if its leader asks
  | { t: 'follow' } // into the match the party is in
  | { t: 'join'; code: string }
  | { t: 'leave' }
  | { t: 'options'; options: Partial<MatchOptions> }
  | { t: 'team'; team: number }
  | { t: 'begin' }
  | { t: 'stats' }
  | { t: 'moment'; seat: number } // somebody's best moment in the match just over
  | { t: 'voice'; on: boolean; mute: number[] } // whether to take part, and who not to hear
  | { t: 'chat'; text: string }
  | { t: 'again' } // what I have no longer fits together: send me everything
  | { t: 'rtc'; type?: string; sdp?: string; candidate?: string; mid?: string };
export type ToClient =
  | { t: 'hi'; token: string; back: boolean }
  | { t: 'room'; room: RoomState | null }
  | { t: 'start'; start: Start; seats: Seated[]; options: MatchOptions }
  | { t: 'seats'; seats: Seated[] }
  | { t: 'stats'; stats: Stats[] }
  | { t: 'end'; winner: number; stats: Stats[]; recap?: Recap[]; next: number }
  | { t: 'plays'; best: Clip | null; all: About[] } // a moment after the end: the best play, and what else can be asked for
  | { t: 'moment'; clip: Clip }
  | { t: 'problem'; what: Problem }
  | { t: 'chat'; id: number; text: string } // who wrote it, by their number in the room
  | { t: 'slow' } // too much chat at once: the last line wasn't passed on
  | { t: 'beat' } // every few seconds, so silence means the connection is gone
  | { t: 'closing' } // the server restarts once this match is over
  | { t: 'rtc'; type?: string; sdp?: string; candidate?: string; mid?: string };
