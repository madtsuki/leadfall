import type { WeaponId } from './sim/config';

/** Every action a key, mouse button or wheel notch can be bound to, in menu order. */
export const ACTIONS = [
  'forward',
  'back',
  'left',
  'right',
  'sprint',
  'jump',
  'crouch',
  'fire',
  'aim',
  'melee',
  'pistol',
  'smg',
  'shotgun',
  'sniper',
  'nextGun',
  'lastGun',
  'wall',
  'heal',
  'dig',
  'melt',
  'alloys',
  'dump',
  'emote',
  'skip',
  'talk',
  'hush',
  'chat',
] as const;
export type Action = (typeof ACTIONS)[number];
export const WEAPON_ACTIONS: WeaponId[] = ['pistol', 'smg', 'shotgun', 'sniper'];

/** Actions that can be held or switched on and off. */
export const TOGGLES = ['sprint', 'crouch', 'aim'] as const;
export type Toggle = (typeof TOGGLES)[number];

/** Two slots per action. '' is an empty slot. Codes are KeyboardEvent.code, Mouse0-4, WheelUp or WheelDown. */
export type Binds = Record<Action, [string, string]>;

export const defaults = (): Binds => ({
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  sprint: ['ShiftLeft', ''],
  jump: ['Space', ''],
  crouch: ['KeyC', ''],
  fire: ['Mouse0', ''],
  aim: ['Mouse2', ''],
  melee: ['KeyG', 'Mouse3'],
  pistol: ['Digit1', ''],
  smg: ['Digit2', ''],
  shotgun: ['Digit3', ''],
  sniper: ['Digit4', ''],
  nextGun: ['WheelDown', ''],
  lastGun: ['WheelUp', ''],
  wall: ['KeyF', ''],
  heal: ['KeyQ', ''],
  dig: ['KeyE', ''],
  melt: ['KeyX', ''],
  alloys: ['KeyT', ''],
  dump: ['KeyZ', ''],
  emote: ['KeyB', ''],
  skip: ['KeyR', ''],
  talk: ['KeyV', ''],
  hush: ['KeyN', ''],
  chat: ['Enter', ''],
});

/** Escape always pauses, and the system keeps the Windows/Command key. */
export const bindable = (code: string) => !!code && !['Escape', 'MetaLeft', 'MetaRight'].includes(code);

/** Puts a code in a slot. One key does one thing, so it leaves any action that had it; that action is returned. */
export function assign(b: Binds, action: Action, slot: 0 | 1, code: string): Action | null {
  let from: Action | null = null;
  for (const a of ACTIONS)
    for (const s of [0, 1] as const)
      if (code && b[a][s] === code && !(a === action && s === slot)) {
        b[a][s] = '';
        if (a !== action) from = a;
      }
  b[action][slot] = code;
  return from;
}

/** Saved settings can be old or damaged: keep what makes sense, default the rest, never share a key. */
export function restore(saved: unknown): Binds {
  const b = defaults();
  if (!saved || typeof saved !== 'object') return b;
  const from = saved as Record<string, unknown>,
    used = new Set<string>();
  const known = ACTIONS.filter(a => Array.isArray(from[a]));
  for (const a of [...known, ...ACTIONS.filter(a => !known.includes(a))]) {
    const src = known.includes(a) ? (from[a] as unknown[]) : b[a];
    b[a] = [0, 1].map(s => {
      const c = src[s];
      if (typeof c !== 'string' || !bindable(c) || used.has(c)) return '';
      used.add(c);
      return c;
    }) as [string, string];
  }
  return b;
}

// ---- names. Letters follow the player's keyboard layout where the browser can tell us (AZERTY shows Z, not W).

const NAMES: Record<string, string> = {
  Mouse0: 'Left mouse',
  Mouse1: 'Middle mouse',
  Mouse2: 'Right mouse',
  Mouse3: 'Mouse 4',
  Mouse4: 'Mouse 5',
  WheelUp: 'Wheel up',
  WheelDown: 'Wheel down',
  ShiftLeft: 'Shift',
  ShiftRight: 'Right Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Right Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Right Alt',
  CapsLock: 'Caps Lock',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Slash: '/',
};
let layout: Map<string, string> | null = null;
export async function readLayout() {
  const kb = (navigator as { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard;
  try {
    layout = (await kb?.getLayoutMap?.()) ?? null;
  } catch {
    /* the plain names are fine */
  }
}
export function nameOf(code: string) {
  if (NAMES[code] && !layout?.has(code)) return NAMES[code];
  const own = layout?.get(code);
  if (own?.trim()) return own.toUpperCase();
  return NAMES[code] ?? code.replace(/^(Key|Digit)/, '').replace(/^Numpad/, 'Num ');
}
export const nameFor = (b: Binds, a: Action) => {
  const c = b[a][0] || b[a][1];
  return c ? nameOf(c) : '';
};
