import { type Action, ACTIONS } from './binds';

/** Held down, this one opens the emotes. Tapped, it does what it says below. */
export const PAD_EMOTE = 13;
/** Held down, this one opens the alloys, where a match has them. Then the D-pad chooses. */
export const PAD_ALLOYS = 12;
/** Both sticks held down melt the gun in hand: too much to lose to one slip of a thumb. */
export const PAD_MELT = [10, 11] as const;
/** Heal and dig together, which mean nothing at once, dump lead. */
export const PAD_DUMP = [5, 2] as const;
/** What each button of a standard controller does in a match. */
export const PAD: Record<number, Action> = {
  0: 'jump',
  1: 'crouch',
  2: 'dig',
  3: 'nextGun',
  4: 'wall',
  5: 'heal',
  6: 'aim',
  7: 'fire',
  8: 'talk',
  10: 'sprint',
  11: 'melee',
  12: 'shotgun',
  13: 'pistol',
  14: 'smg',
  15: 'sniper',
};
const XBOX = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'Left stick', 'Right stick click'],
  SONY = ['Cross', 'Circle', 'Square', 'Triangle', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3'],
  CROSS = ['D-pad up', 'D-pad down', 'D-pad left', 'D-pad right'];

/** What a button is called on the controller in use. */
export function padName(a: Action, id = ''): string {
  if (a === 'forward' || a === 'back' || a === 'left' || a === 'right') return 'Left stick';
  if (a === 'emote') return `Hold ${CROSS[1].replace('D', 'd')}`;
  if (a === 'alloys') return `Hold ${CROSS[0].replace('D', 'd')}`;
  if (a === 'melt') return 'Hold both sticks';
  const names = [...(/054c|dualsense|dualshock|playstation/i.test(id) ? SONY : XBOX), ...CROSS];
  if (a === 'dump') return `Hold ${PAD_DUMP.map(n => names[n]).join(' + ')}`;
  // A replay is skipped with the button that changes guns, which has nothing else to do then.
  const n = a === 'skip' ? 3 : Number(Object.keys(PAD).find(k => PAD[+k] === a) ?? -1);
  return names[n] ?? '';
}

/** Everything a controller can do, in menu order. The stick that moves you counts once. */
export const padActions = () =>
  ACTIONS.filter(a => !['back', 'left', 'right'].includes(a) && padName(a) !== '');

/** A stick's push: nothing in the middle, gentle at first, full at the edge. */
export function push(x: number, y: number, dead = 0.14): [number, number] {
  const size = Math.hypot(x, y);
  if (size < dead) return [0, 0];
  const k = Math.min(1, (size - dead) / (0.97 - dead)) ** 1.8 / size;
  return [x * k, y * k];
}

/** Moves around the menus with a controller, using the same controls the keyboard does. */
export function padMenu(root: HTMLElement, code: string) {
  const layer = root.querySelector<HTMLElement>('.sheet') ?? root.querySelector<HTMLElement>('.side');
  if (!layer || layer.inert) return;
  const now = document.activeElement as HTMLInputElement | null,
    here = now && layer.contains(now) ? now : null;
  const stops = [...layer.querySelectorAll<HTMLInputElement>('button, input, [tabindex="0"]')].filter(
    e =>
      !e.disabled &&
      e.tabIndex >= 0 &&
      e.offsetParent !== null &&
      // A row of choices is one stop.
      (e.type !== 'radio' || e.checked || !layer.querySelector(`input[name="${e.name}"]:checked`)),
  );
  const go = (d: number) => {
    const i = here ? stops.indexOf(here) : -1,
      to = stops[i < 0 ? 0 : (i + d + stops.length) % stops.length];
    to?.focus();
    to?.scrollIntoView({ block: 'nearest' });
  };
  const turn = (d: number) => {
    if (here?.type === 'range') {
      d > 0 ? here.stepUp() : here.stepDown();
      here.dispatchEvent(new Event('input', { bubbles: true }));
      here.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (here?.type === 'radio') {
      const all = [...layer.querySelectorAll<HTMLInputElement>(`input[name="${here.name}"]`)],
        to = all[all.indexOf(here) + d];
      to?.click();
      to?.focus();
    } else if (here?.getAttribute('role') === 'tab')
      here.dispatchEvent(
        new KeyboardEvent('keydown', { code: d > 0 ? 'ArrowRight' : 'ArrowLeft', bubbles: true }),
      );
    else go(d);
  };
  if (code === 'Pad12') go(-1);
  else if (code === 'Pad13') go(1);
  else if (code === 'Pad14') turn(-1);
  else if (code === 'Pad15') turn(1);
  else if (code === 'Pad0') here?.click();
  else if (code === 'Pad1') layer.querySelector<HTMLElement>('.done, #back, #go')?.click();
}
