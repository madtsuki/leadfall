import { type Emote, EMOTES } from './sim/emotes';
import { S } from './strings';

/** A head and a few lines, in a box of 40 by 40. */
const FIGURES: Record<Emote, [head: string, body: string]> = {
  twerk: ['30 13', 'M26 17 14 22M14 22l6 6-4 8M14 22l-3 7 1 7M24 18l-2 9M8 14l-3-3M6 20H2'],
  floss: ['20 8', 'M20 12l-2 12M18 24l-3 12M18 24l6 12M20 15l10 9M20 15l6 12M6 17l-3 5M10 27l-4 3'],
  disco: ['19 9', 'M19 13l1 12M20 25l-5 11M20 25l5 11M19 16l11-12M19 16l-7 4 6 4'],
  robot: ['20 8', 'M20 12v13M20 25l-4 11M20 25l4 11M20 15h-9V6M20 15h9v9'],
  cossack: ['17 10', 'M17 14v11M17 25l-5 4 3 7M17 25l17 3M17 17l-6 4h11l-5-4'],
  chicken: ['20 9', 'M20 13v12M20 25l-5 5 2 6M20 25l5 5-2 6M20 15l-9-3 5 7M20 15l9-3-5 7'],
  jacks: ['20 11', 'M20 15v10M20 25l-9 11M20 25l9 11M20 17l-8-12M20 17l8-12'],
  pushups: ['33 15', 'M29 19 4 30M28 20l-4 5 4 6M4 30v3'],
};
const icon = (e: Emote) => {
  const [head, body] = FIGURES[e],
    [x, y] = head.split(' ');
  return `<circle cx="${x}" cy="${y}" r="4"/><path d="${body}"/>`;
};

const INNER = 74,
  OUTER = 190,
  MIDDLE = 136,
  /** Space between slices, in units of the picture. */
  GAP = 5;
const at = (r: number, a: number) => `${(Math.sin(a) * r).toFixed(1)} ${(-Math.cos(a) * r).toFixed(1)}`;

/** The wheel the emotes are picked from. The first is at the top, and they go round clockwise. */
export function emoteWheel() {
  const turn = (Math.PI * 2) / EMOTES.length;
  const slices = EMOTES.map((e, i) => {
    const mid = i * turn,
      [o, n] = [OUTER, INNER].map(r => turn / 2 - GAP / 2 / r),
      [x, y] = at(MIDDLE, mid).split(' ');
    return `<g><path class="slice" d="M${at(OUTER, mid - o)}A${OUTER} ${OUTER} 0 0 1 ${at(OUTER, mid + o)}L${at(INNER, mid + n)}A${INNER} ${INNER} 0 0 0 ${at(INNER, mid - n)}Z"/><g class="figure" transform="translate(${x} ${+y - 10}) scale(1.15) translate(-20 -20)">${icon(e)}</g><text x="${x}" y="${+y + 29}">${S.emotes[e]}</text></g>`;
  }).join('');
  return `<div class="emotes" aria-hidden="true"><svg viewBox="-200 -200 400 400">${slices}</svg><p><b></b><span></span></p></div>`;
}
