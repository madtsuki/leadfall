import { type Action, ACTIONS, assign, bindable, type Binds, defaults, nameOf, TOGGLES } from './binds';
import { RANGES, type Settings } from './settings';
import { LEAD } from './sim/config';
import { fill, S } from './strings';

const GROUPS: { title: string; actions: Action[] }[][] = [
  [{ title: S.groupMove, actions: ['forward', 'back', 'left', 'right', 'sprint', 'jump', 'crouch'] }],
  [
    { title: S.groupFun, actions: ['emote'] },
    { title: S.groupDead, actions: ['skip'] },
    { title: S.groupChat, actions: ['chat', 'talk', 'hush'] },
  ],
  [
    {
      title: S.groupFight,
      actions: ['fire', 'aim', 'melee', 'wall', 'heal', 'dig', 'melt', 'dump', 'alloys'],
    },
    { title: S.groupGuns, actions: ['pistol', 'smg', 'shotgun', 'sniper', 'nextGun', 'lastGun'] },
  ],
];
const label = (a: Action) => S.actions[a];
let stop: (() => void) | null = null;

/** Leaving a menu mid-capture must not leave it waiting for a key. */
export const cancelBinding = () => stop?.();

/** The keys page: click a slot, then press a key, click a mouse button or turn the wheel. */
export function bindsUi(saved: Settings, save: () => void): HTMLElement {
  const group = (g: { title: string; actions: Action[] }) => `
    <section><h3>${g.title}</h3>${g.actions
      .map(
        a =>
          `<div class="bind" data-row="${a}"><span>${label(a)}</span>${[0, 1]
            .map(s => `<button type="button" class="cap" data-a="${a}" data-s="${s}"></button>`)
            .join('')}</div>`,
      )
      .join('')}</section>`;
  const holds = `<section><h3>${S.groupHold}</h3>${TOGGLES.map(
    t =>
      `<fieldset class="hold"><legend>${label(t)}</legend><div class="seg small">${[false, true]
        .map(
          v =>
            `<label><input type="radio" name="hold-${t}" value="${+v}" ${saved.toggles[t] === v ? 'checked' : ''}><span>${v ? S.toggle : S.hold}</span></label>`,
        )
        .join('')}</div></fieldset>`,
  ).join('')}</section>`;
  const [lo, hi] = RANGES.dumpShare;
  const share = `<section><h3>${label('dump')}</h3><label class="share"><span>${S.dumpShare}</span><input type="range" name="dumpShare" min="${lo}" max="${hi}" step="${LEAD.dumpStep}" value="${saved.dumpShare}"><output></output><small>${S.dumpShareNote}</small></label></section>`;
  const root = document.createElement('div');
  root.className = 'binds';
  root.innerHTML = `
    <div class="bind-cols"><div>${GROUPS[0].map(group).join('')}${holds}${GROUPS[1].map(group).join('')}</div><div>${group(GROUPS[2][0])}${share}${group(GROUPS[2][1])}</div></div>
    <footer><p aria-live="polite"></p><button type="button" class="link undo" hidden>${S.undo}</button><button type="button" class="btn quiet reset">${S.bindReset}</button></footer>`;
  const note = root.querySelector<HTMLElement>('footer p')!,
    undo = root.querySelector<HTMLButtonElement>('.undo')!,
    caps = [...root.querySelectorAll<HTMLButtonElement>('.cap')];
  const range = root.querySelector<HTMLInputElement>('.share input')!,
    amount = () => {
      range.style.setProperty('--at', `${((saved.dumpShare - lo) / (hi - lo)) * 100}%`);
      range.nextElementSibling!.textContent = `${saved.dumpShare}%`;
    };
  range.addEventListener('input', () => {
    saved.dumpShare = Number(range.value);
    amount();
    save();
  });
  amount();
  let before: Binds | null = null;

  const say = (text: string, tone = '') => {
    note.textContent = text;
    note.className = tone;
  };
  const rest = () => {
    const open = ACTIONS.filter(a => !saved.binds[a][0] && !saved.binds[a][1]);
    if (open.length) say(fill(S.bindMissing, { list: open.map(label).join(', ') }), 'warn');
    else if (Object.values(saved.binds).some(p => p.some(c => c.startsWith('Control'))))
      say(S.bindCtrl, 'warn');
    else say(S.bindHelp);
  };
  const paint = () => {
    for (const b of caps) {
      const a = b.dataset.a as Action,
        s = Number(b.dataset.s) as 0 | 1,
        code = saved.binds[a][s],
        missing = !s && !saved.binds[a][0] && !saved.binds[a][1];
      b.textContent = code ? nameOf(code) : missing ? S.bindNone : '+';
      b.className = `cap ${code ? '' : missing ? 'missing' : 'empty'}`;
      b.setAttribute('aria-label', `${label(a)}: ${code ? nameOf(code) : S.bindNone}`);
    }
    root.classList.remove('waiting');
    undo.hidden = !before;
  };
  const flash = (a: Action) =>
    root
      .querySelector(`[data-row="${a}"]`)!
      .animate([{ background: '#ff8a2a55' }, { background: '#ff8a2a00' }], {
        duration: 900,
        easing: 'ease-out',
      });
  const change = (f: () => void) => {
    before = structuredClone(saved.binds);
    f();
    save();
    paint();
    rest();
  };

  const listen = (b: HTMLButtonElement) => {
    stop?.();
    const a = b.dataset.a as Action,
      s = Number(b.dataset.s) as 0 | 1;
    root.classList.add('waiting');
    b.classList.add('listening');
    b.classList.remove('empty', 'missing');
    b.textContent = S.bindPress;
    undo.hidden = true;
    say(fill(S.bindWaiting, { action: label(a) }));
    const end = () => {
      stop = null;
      for (const [t, f] of on) removeEventListener(t, f, true);
      paint();
      rest();
    };
    const take = (e: Event, code: string) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (code === 'Escape') return end();
      const clear = code === 'Backspace' || code === 'Delete';
      if (!clear && !bindable(code)) return say(S.bindTaken, 'warn');
      let from: Action | null = null;
      change(() => (from = assign(saved.binds, a, s, clear ? '' : code)));
      const lost = from as Action | null;
      end();
      if (!clear) flash(a);
      if (!lost) return;
      flash(lost);
      const left = saved.binds[lost].some(Boolean);
      say(
        fill(left ? S.bindMoved : S.bindMovedNone, { key: nameOf(code), from: label(lost) }),
        left ? '' : 'warn',
      );
    };
    const on: [string, (e: Event) => void][] = [
      ['keydown', e => void (!(e as KeyboardEvent).repeat && take(e, (e as KeyboardEvent).code))],
      [
        'mousedown',
        e => {
          swallow();
          take(e, `Mouse${(e as MouseEvent).button}`);
        },
      ],
      [
        'wheel',
        e =>
          void ((e as WheelEvent).deltaY && take(e, (e as WheelEvent).deltaY < 0 ? 'WheelUp' : 'WheelDown')),
      ],
    ];
    for (const [t, f] of on) addEventListener(t, f, { capture: true, passive: false });
    stop = end;
  };

  root.addEventListener('click', e => {
    const b = (e.target as HTMLElement).closest('button');
    if (!b) return;
    if (b.classList.contains('reset')) {
      change(() => (saved.binds = defaults()));
      say(S.bindWasReset);
    } else if (b === undo && before) {
      saved.binds = before;
      before = null;
      save();
      paint();
      rest();
      root.querySelector<HTMLElement>('.reset')!.focus();
    } else if (b.dataset.a) listen(b);
  });
  root.addEventListener('change', e => {
    const i = e.target as HTMLInputElement;
    if (!i.name.startsWith('hold-')) return;
    saved.toggles[i.name.slice(5) as 'aim'] = i.value === '1';
    save();
  });
  paint();
  rest();
  return root;
}

/** The press that made a binding must not also click what is under the pointer, or go back a page. */
function swallow() {
  const types = ['mouseup', 'click', 'auxclick'];
  const eat = (e: Event) => {
    e.preventDefault();
    e.stopImmediatePropagation();
    // The click follows its mouseup straight away; after that the mouse is the menu's again.
    if (e.type === 'mouseup') setTimeout(() => types.forEach(t => removeEventListener(t, eat, true)), 0);
  };
  for (const t of types) addEventListener(t, eat, true);
}
