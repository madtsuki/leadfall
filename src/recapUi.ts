import type { Named, Recap, Title, Traded } from './sim/recap';
import type { Entry } from './statsUi';
import { fill, S } from './strings';

const R = S.recap;
const whole = (n: number) => Math.round(n).toLocaleString('en');
const nameOf = (id: Title) => R.titles[id][0];
const why = ({ id, n, of }: Named) =>
  fill(R.titles[id][1], { n: whole(n), of: of >= 10 ? whole(of) : of.toLocaleString('en') });
/** Drawn beside the word, which says the same. */
const ARROWS = {
  up: 'M2 12 12 2M5 2h7v7',
  down: 'M2 2l10 10M5 12h7V5',
  even: 'M1 7h12M8 2l5 5-5 5',
  swing: 'M1 9l4-5 4 6 4-5',
  none: 'M4 7h6',
};

/** What was given above the line and what was taken below it, from the start of the match to its end. */
function course(bars: Traded[]) {
  const top = Math.max(1, ...bars.flat()),
    high = (n: number) => `${((n / top) * 100).toFixed(1)}%`;
  return `<figure aria-hidden="true"><div class="bars">${bars
    .map(
      ([gave, took]) =>
        `<span title="${fill(R.stretch, { gave: whole(gave), took: whole(took) })}"><i style="height:${high(gave)}"></i><i style="height:${high(took)}"></i></span>`,
    )
    .join(
      '',
    )}</div><figcaption><span>${R.start}</span><span class="key"><i></i>${R.gave}</span><span class="key"><i></i>${R.took}</span><span>${R.end}</span></figcaption></figure>`;
}
function wentLike({ trend, first, last, peak, more, bars }: NonNullable<Recap['course']>) {
  const says = fill(R.says[trend], {
    gave1: whole(first[0]),
    took1: whole(first[1]),
    gave2: whole(last[0]),
    took2: whole(last[1]),
    peak: R.quarters[peak],
  });
  return `<div class="went"><h4><svg viewBox="0 0 14 14" aria-hidden="true"><path d="${ARROWS[trend]}"/></svg>${R.trends[trend]}</h4>
    <p>${says}${more ? ` ${R.more}` : ''}</p>${trend === 'none' ? '' : course(bars)}</div>`;
}
const card = ({ name, color, recap }: Entry, i: number) => {
  const [best, second] = recap!.titles;
  return `<article data-card="${i}"><p class="who"><i style="background:${color}"></i>${name}</p>
    <h3>${nameOf(best.id)}</h3><p>${why(best)}</p>
    ${second ? `<p class="also"><b>${nameOf(second.id)}</b> ${why(second)}</p>` : ''}
    ${recap!.course ? wentLike(recap!.course) : `<p class="aside">${R.bot}</p>`}</article>`;
};

/** What the match said about everyone: who you are in it, and how it went. */
export function recapPage(list: Entry[], sound: () => void) {
  const page = document.createElement('div');
  page.className = 'recap';
  // Every card is there from the start, one on top of the other, so changing between them never moves anything.
  page.innerHTML = `<div class="cards" aria-live="polite">${list.map(card).join('')}</div>
    <ul>${list
      .map(
        ({ name, color, recap }, i) =>
          `<li><button type="button" data-of="${i}"><i style="background:${color}"></i><span>${name}</span><em>${nameOf(recap!.titles[0].id)}</em></button></li>`,
      )
      .join('')}</ul>`;
  const show = (at: number) => {
    for (const c of page.querySelectorAll<HTMLElement>('[data-card]'))
      c.classList.toggle('on', c.dataset.card === String(at));
    for (const b of page.querySelectorAll<HTMLElement>('[data-of]'))
      b.setAttribute('aria-pressed', String(b.dataset.of === String(at)));
  };
  for (const b of page.querySelectorAll<HTMLElement>('[data-of]'))
    b.addEventListener('click', () => {
      sound();
      show(Number(b.dataset.of));
    });
  show(
    Math.max(
      0,
      list.findIndex(e => e.you),
    ),
  );
  return page;
}
