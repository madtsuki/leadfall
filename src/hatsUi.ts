import {
  available,
  hasFront,
  type Hat,
  HAT_COLORS,
  HAT_WAYS,
  type HatColor,
  type HatWay,
  lastDay,
  seasonal,
  worn,
} from './hats';
import { DYES } from './render/hats';
import type { Settings } from './settings';
import { fill, S } from './strings';

interface On {
  save(): void;
  dress(): void;
  hats(list: readonly Hat[], size: number): string[];
}

/** The hat page: pictures to pick from, seasonal ones only while they last, a color for the everyday ones, and which way to wear it. */
export function hatsUi(saved: Settings, on: On): HTMLElement {
  const now = new Date(),
    list = available(now),
    root = document.createElement('div');
  const css = (c: HatColor) => `#${DYES[c].toString(16).padStart(6, '0')}`;
  const until = (h: Hat) => {
    const d = lastDay(h, now);
    return d
      ? `<small>${fill(S.hatUntil, { date: d.toLocaleDateString('en', { month: 'long', day: 'numeric' }) })}</small>`
      : '';
  };
  const picked = worn(saved.hat, now);
  root.className = 'hats';
  root.innerHTML = `
    <div class="tiles" role="radiogroup" aria-label="${S.tabHat}">${list
      .map(
        h =>
          `<label><input type="radio" name="hat" value="${h}" ${h === picked ? 'checked' : ''}><span><img alt="" width="112" height="112">${S.hats[h]}${until(h)}</span></label>`,
      )
      .join('')}</div>
    <p>${S.hatNote}</p>
    <div class="worn"><div class="dyes"></div>
    <fieldset class="way"><legend>${S.hatWay}</legend><div class="seg">${HAT_WAYS.map(
      w =>
        `<label><input type="radio" name="hatWay" value="${w}" ${w === saved.hatWay ? 'checked' : ''}><span>${S.hatWays[w]}</span></label>`,
    ).join('')}</div></fieldset></div>`;
  const pictures = () => {
    const src = on.hats(list, 112);
    root.querySelectorAll('img').forEach((q, i) => (q.src = src[i]));
  };
  const dyes = root.querySelector<HTMLElement>('.dyes')!;
  const paint = () => {
    const h = worn(saved.hat, now);
    root.querySelector<HTMLElement>('.way')!.hidden = !hasFront(h);
    dyes.innerHTML =
      h === 'none'
        ? ''
        : seasonal(h)
          ? S.hatOwnColor
          : `<b>${S.hatColor}</b>${HAT_COLORS.map(c => `<label style="--dye:${css(c)}" title="${S.hatColors[c]}"><input type="radio" name="hatColor" value="${c}" aria-label="${S.hatColors[c]}" ${saved.hatColor === c ? 'checked' : ''}><span></span></label>`).join('')}`;
  };
  pictures();
  paint();
  root.addEventListener('change', e => {
    const i = e.target as HTMLInputElement;
    if (i.name === 'hat') {
      saved.hat = i.value as Hat;
      paint();
    } else {
      if (i.name === 'hatWay') saved.hatWay = i.value as HatWay;
      else saved.hatColor = i.value as HatColor;
      pictures();
    }
    on.dress();
    on.save();
  });
  return root;
}
