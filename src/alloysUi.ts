import { type Alloy, ALLOY, ALLOYS, type Build, masteryOf, TIERS, tierOf } from './sim/alloys';
import type { World } from './sim/world';
import { fill, S } from './strings';

/** One picture for each alloy, in whatever color the text around it has. */
const SHAPES: Record<Alloy, string> = {
  quicksilver:
    '<path d="M11 2c.7 3 4 4.800 4 8.200A4.100 4.100 0 0 1 11 14.300a4.100 4.100 0 0 1-4-4.100C7 6.800 10.300 5 11 2zM1 6h5v1.800H1zM0 10h5v1.800H0z"/>',
  glass:
    '<path d="M4.500 1.500h7L15.500 6 8 15 .5 6zM3.600 6 8 11.600 12.400 6l-1.700-2.500H5.300z" fill-rule="evenodd"/>',
  lodestone:
    '<path d="M1.500 1.500h4v6.800a2.500 2.500 0 0 0 5 0V1.500h4v6.800a6.500 6.500 0 0 1-13 0zM1.500 4.800h4v1.300h-4zM10.500 4.800h4v1.300h-4z" fill-rule="evenodd"/>',
  plate: '<path d="M8 .8 14.500 3v5c0 3.600-2.700 6-6.500 7.400C4.200 14 1.500 11.600 1.500 8V3z"/>',
  furnace:
    '<path d="M8.500.5c.6 2.700 5 4.500 5 9a5.500 5.500 0 0 1-11 .3c0-2.500 1.700-3.800 2.200-5.700 1.100.6 1.700 1.500 1.900 2.500C8 5.200 9 2.800 8.500.5z"/>',
  mason:
    '<path d="M0 2.500h9v3.300H0zM10.200 2.500H16v3.300h-5.800zM0 7h5.800v3.300H0zM7 7h9v3.300H7zM0 11.500h9v3.300H0zM10.200 11.500H16v3.300h-5.800z"/>',
};
export const alloyIcon = (a: Alloy) =>
  `<svg class="alloy" viewBox="0 0 16 16" aria-hidden="true">${SHAPES[a]}</svg>`;
export const oreIcon =
  '<svg class="ore" viewBox="0 0 18 16" aria-hidden="true"><path d="M5 1h7l5 6-3 8H4L1 8z"/><path d="M5 1l3 6h9M8 7l-4 8M8 7 1 8" fill="none"/></svg>';

/** Somebody's alloys in short: what they have most of comes first. */
export const buildIcons = (b: Build, most: number = ALLOYS.length) =>
  ALLOYS.filter(a => tierOf(b, a))
    .sort((x, y) => tierOf(b, y) - tierOf(b, x))
    .slice(0, most)
    .map(
      a =>
        `<span class="has t${tierOf(b, a)}" title="${S.alloys[a].name}">${alloyIcon(a)}<i>${'<u></u>'.repeat(tierOf(b, a))}</i></span>`,
    )
    .join('');

/** What a tier does, with its numbers from the rules. */
export function tierText(a: Alloy, tier: number) {
  const pct = (k: number) => Math.round(Math.abs(k) * 100),
    { quicksilver: q, lodestone: l, plate: p, furnace: f, mason: m, glass: g } = ALLOY;
  const n: Record<Alloy, Record<string, number>> = {
    quicksilver: { speed: pct(q.speed - 1), climb: pct(1 - q.climb), rush: pct(q.rush - 1), t: q.rushTime },
    glass: { near: g.near, brittle: pct(g.brittle - 1) },
    lodestone: { reach: l.reach, lead: pct(l.lead), health: pct(l.health) },
    plate: { one: p.shield[1], two: p.shield[2] },
    furnace: { cool: pct(f.cool - 1), rate: pct(f.rate - 1), t: f.freeTime },
    mason: { cost: m.cost, more: pct(m.hp / 160 - 1), through: pct(m.through), theirs: m.theirs },
  };
  const t = S.alloys[a];
  return fill(tier ? t.tiers[tier - 1] : t.catch, n[a]);
}

/** The panel you pick alloys from. It lies over the bottom of the screen, and the match goes on behind it. */
export class Shop {
  readonly root = document.createElement('section');
  private cards: HTMLElement[];
  private was = '';
  open = false;

  constructor() {
    this.root.className = 'shop';
    this.root.setAttribute('aria-label', S.alloysTitle);
    this.root.innerHTML = `<header><b>${S.alloysTitle}</b><p>${oreIcon}<strong></strong></p><span></span><em><kbd></kbd>${S.alloysClose}</em></header><ol>${ALLOYS.map(
      (a, i) =>
        `<li><h4><kbd>${i + 1}</kbd>${alloyIcon(a)}<b>${S.alloys[a].name}</b></h4><ul>${Array.from(
          { length: TIERS },
          (_, t) => `<li><i></i><span>${tierText(a, t + 1)}</span></li>`,
        ).join('')}</ul><small>${tierText(a, 0)}</small><p class="cost"></p></li>`,
    ).join('')}</ol>`;
    this.cards = [...this.root.querySelectorAll<HTMLElement>('ol > li')];
  }

  /** `pick` is the one marked with a controller, or -1. */
  show(w: World, open: boolean, key: string, pick: number) {
    this.open = open && w.trades;
    this.root.classList.toggle('show', this.open);
    if (!this.open) return;
    const me = w.players[0],
      ore = Math.floor(w.ore[0]),
      b = w.builds[0],
      calm = w.instant(me),
      state = [ore, b, calm, key, pick, me.smelt].join();
    if (state === this.was) return;
    this.was = state;
    const $ = <T extends HTMLElement>(q: string) => this.root.querySelector<T>(q)!;
    $('header strong').textContent = w.practice ? S.free : String(ore);
    $('header > span').textContent = w.practice
      ? S.alloysRange
      : calm
        ? S.alloysNow
        : fill(S.alloysFight, { n: ALLOY.time });
    $('header kbd').textContent = key;
    this.root.classList.toggle('brief', !calm);
    this.root.classList.toggle('pad', pick >= 0);
    ALLOYS.forEach((a, i) => {
      const has = tierOf(b, a),
        { cost, no } = w.offer(0, a),
        full = has >= TIERS,
        c = this.cards[i];
      c.className = `${full ? 'maxed' : no === 'ore' ? 'poor' : no ? 'shut' : 'can'}${pick === i ? ' under' : ''}`;
      c.querySelectorAll('ul li').forEach((q, t) => (q.className = t < has ? 'on' : t === has ? 'next' : ''));
      const top = masteryOf(b);
      c.querySelector('.cost')!.innerHTML = full
        ? w.practice
          ? S.alloyEmpty
          : S.alloyFull
        : no === 'one'
          ? fill(S.alloyOne, { name: S.alloys[top!].name })
          : w.practice
            ? S.alloyTake
            : `${oreIcon}<b>${cost}</b>${no === 'ore' ? `<span>${fill(S.alloyShort, { n: cost - ore })}</span>` : ''}`;
    });
  }

  /** Shakes the card of one that can't be had. */
  refuse(a: Alloy, still: boolean) {
    const c = this.cards[ALLOYS.indexOf(a)];
    c.animate(
      [0, -6, 6, -3, 2, 0].map(x => ({ translate: `${still ? 0 : x}px 0` })),
      { duration: 260 },
    );
    c.querySelector('.cost')!.animate([{ color: '#c8260b' }, {}], { duration: 900, easing: 'ease-in' });
  }
  took(a: Alloy) {
    this.cards[ALLOYS.indexOf(a)].animate(
      [{ boxShadow: 'inset 0 0 0 4px #ff8a2a' }, { boxShadow: 'inset 0 0 0 4px #ff8a2a00' }],
      { duration: 700, easing: 'ease-in' },
    );
  }
}

/** Whether you have the ore for anything. Never in a match without alloys, or one that is over. */
export const canBuy = (w: World) => w.trades && !w.practice && ALLOYS.some(a => !w.offer(0, a).no);
