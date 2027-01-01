import type { Cause } from './sim/config';
import { type Badge, BADGES } from './sim/badges';
import { S } from './strings';

/** Guns from the side, all facing right and to the same scale. */
const GUNS: Record<Cause, [w: number, d: string]> = {
  pistol: [22, 'M2 3h18v5h-8l-1 2H8l-2 6H1l2-8H2z'],
  smg: [34, 'M1 4h6v1h17v1h8v3h-8v1h-5l2 8h-4l-2-8h-2l-2 5H7l2-5H6L3 12H1z'],
  shotgun: [44, 'M1 8l9-3h33v3H26v3h-9v-2h-4l-2 2-8 4H1z'],
  melee: [
    24,
    'M0 5h6v9H0zM7 3h7v13H7zM15 3h7v2.500h-7zM15 6.500h8V9h-8zM15 10h8v2.500h-8zM15 13.500h6V16h-6z',
  ],
  sniper: [50, 'M1 8l9-2h4V4h-1V1h14v3h-1v2h23v2H28v2H17l-1 4h-4l1-4h-2l-8 4H1z'],
};
export const gunIcon = (id: Cause) =>
  `<svg class="gun" viewBox="0 0 ${GUNS[id][0]} 18" style="width:${GUNS[id][0]}px"><path d="${GUNS[id][1]}"/></svg>`;
export const headIcon =
  '<svg class="headshot" viewBox="0 0 18 18"><circle cx="9" cy="9" r="5" /><path d="M9 0v5M9 13v5M0 9h5M13 9h5"/></svg>';
export const fallIcon =
  '<svg class="fall" viewBox="0 0 22 18"><path d="M0 1h7v4H0zM15 1h7v4h-7zM9.500 1h3v7H16l-5 6-5-6h3.500zM0 15q2.700-2 5.500 0t5.500 0 5.500 0 5.500 0v3H0z"/></svg>';
export const flameIcon =
  '<svg viewBox="0 0 12 14"><path d="M6.5 0c.6 2.6 4.5 4.300 4.500 8.400A4.900 4.900 0 0 1 6 13.800 4.900 4.900 0 0 1 1 8.700C1 6.400 2.600 5.200 3 3.500c1 .5 1.500 1.300 1.700 2.200C6 4.400 6.700 2.300 6.500 0z"/></svg>';

export const flagIcon =
  '<svg class="pennant" viewBox="0 0 14 16"><path d="M2 1h1.800v1L13 5.800 3.800 9.800V16H2z"/></svg>';

const bullets = (n: number) =>
  Array.from({ length: n }, (_, i) => {
    const x = 20 + (i - (n - 1) / 2) * 6;
    return `<path d="M${x - 2} 27V17q0-4 2-5 2 1 2 5v10z"/>`;
  }).join('');
const flame = (k: number) =>
  `<g transform="translate(20 21) scale(${k}) translate(-6 -7)"><path d="M6.500 0c.6 2.600 4.500 4.300 4.500 8.400A4.900 4.900 0 0 1 6 13.800 4.900 4.900 0 0 1 1 8.700C1 6.400 2.600 5.200 3 3.500c1 .5 1.500 1.300 1.700 2.200C6 4.400 6.700 2.300 6.500 0z"/></g>`;
const line = (d: string) => `<path class="line" d="${d}"/>`;
const ICONS: Record<Badge, string> = {
  double: bullets(2),
  triple: bullets(3),
  quad: bullets(4),
  frenzy: `${bullets(3)}${line('M10 30h20')}`,
  warm: flame(1),
  redHot: flame(1.25),
  whiteHot: flame(1.45),
  molten: `${flame(1.3)}${line('M10 32q5-3 10 0t10 0')}`,
  first: '<path d="M17 28V16l-4 2v-4l6-3h4v17z"/>',
  bullseye: `${line('M20 9v6M20 25v6M9 20h6M25 20h6')}<circle class="line" cx="20" cy="20" r="7.500"/><circle cx="20" cy="20" r="2.500"/>`,
  longShot: line('M9 20h19M23 14l7 6-7 6M12 15v10'),
  closeCall: line('M8 21h6l3-8 5 14 3-6h7'),
  payback: line('M28 25a9 9 0 1 1 1-8M30 10v7h-7'),
  quenched: '<path d="M20 9c1 5 7 8 7 14a7 7 0 0 1-14 0c0-6 6-9 7-14z"/>',
  slider: line('M9 28h22M12 23l8-3 3-7M20 20l7 3M10 18h5M9 14h6'),
  airborne: line('M20 29V13M13 19l7-7 7 7M13 29h14'),
};
const KIND = (b: Badge) => {
  const i = BADGES.indexOf(b);
  return i < 4 ? 'burst' : i < 8 ? 'run' : 'feat';
};
const SHAPES = {
  burst: '<path class="disc" d="M20 2l15.600 9v18L20 38 4.400 29V11z"/>',
  run: '<circle class="disc" cx="20" cy="20" r="18"/>',
  feat: '<path class="disc" d="M9 4h22l6 16-6 16H9L3 20z"/>',
};
export const badgeIcon = (b: Badge) =>
  `<svg class="badge ${KIND(b)} ${b}" viewBox="0 0 40 40" aria-hidden="true">${SHAPES[KIND(b)]}${ICONS[b]}</svg>`;

/** Everything someone earned this match, best first. */
export function badgeRow(got: Partial<Record<Badge, number>>, named = false) {
  const order = [...BADGES.slice(0, 4).reverse(), ...BADGES.slice(4, 8).reverse(), ...BADGES.slice(8)];
  const list = order.filter(b => got[b]);
  if (!list.length) return '';
  return `<ul class="badges${named ? ' named' : ''}" aria-label="${S.badges}">${list
    .map(
      b =>
        `<li title="${S.badge[b]}: ${S.badgeFor[b]}">${badgeIcon(b)}${
          named
            ? `<span>${S.badge[b]}<small>${S.badgeFor[b]}</small></span><b>${got[b]}</b>`
            : got[b]! > 1
              ? `<b>${got[b]}</b>`
              : ''
        }</li>`,
    )
    .join('')}</ul>`;
}
