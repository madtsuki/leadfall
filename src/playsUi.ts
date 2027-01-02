import type { About } from './net/reel';
import { fill, S } from './strings';

/** What a play was made of, in a few words: the kills, then the best of what else there was. */
export function sayPlay(p: About) {
  const names: Record<string, string> = { ...S.badge, ...S.deeds },
    kills = p.kills > 1 ? [fill(S.playKills, { n: p.kills })] : p.kills ? [S.playKill] : [],
    out = [...kills, ...p.deeds.slice(0, 2).map(d => names[d])];
  return out.length ? out.join(', ') : fill(S.playDamage, { n: p.damage });
}

interface Shown {
  id: number;
  name: string;
  best: boolean;
  note: string;
}
const icon = '<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M1 1l10 6-10 6z"/></svg>';
/** In somebody's row of the results. */
export const watchButton = (p?: Shown) => {
  if (!p) return '';
  const says = fill(S.watchPlay, p as unknown as Record<string, string>);
  return `<button class="watchit" type="button" data-watch="${p.id}" aria-label="${says}" title="${says}">${icon}</button>`;
};
/** One with a button to itself. */
export const playCard = (p: Shown) =>
  `<button class="playcard" type="button" data-watch="${p.id}"><i>${icon}</i><span><small>${p.best ? S.playOfGame : S.bestMoment}</small><b>${p.name}</b><em>${p.note}</em></span></button>`;
