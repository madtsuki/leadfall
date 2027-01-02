import { WEAPONS, type WeaponId } from './sim/config';
import type { Recap } from './sim/recap';
import { type Career, shotsOf, type Stats } from './sim/stats';
import { badgeRow } from './badges';
import { fill, S } from './strings';

export interface Entry {
  name: string;
  color: string;
  you: boolean;
  stats: Stats;
  /** Only once the match is over. */
  recap?: Recap;
}

const T = S.stat;
const whole = (n: number) => Math.round(n).toLocaleString('en');
/** Nothing fired is not the same as nothing hit. */
const share = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : S.none);
const accuracy = (s: Stats) => {
  const { shots, hits } = shotsOf(s);
  return share(hits, shots);
};
const metres = (n: number) =>
  n >= 1000 ? fill(S.km, { n: (n / 1000).toFixed(1) }) : fill(S.metres, { n: whole(n) });
const clock = (s: number) =>
  s >= 3600
    ? fill(S.hours, { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) })
    : fill(S.minutes, { m: Math.floor(s / 60), s: Math.floor(s % 60) });

/** The four figures shown beside the score. */
export const headline = (s: Stats) =>
  `<dl class="figures">${[
    [T.accuracy, accuracy(s)],
    [T.damage, whole(s.damage)],
    [T.healed, whole(s.healed)],
    [T.collected, whole(s.picked + s.dug)],
  ]
    .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
    .join('')}</dl>`;

const table = (head: string[], rows: string[]) =>
  `<div class="wide"><table><thead><tr>${head.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
const cells = (list: string[]) => list.map(v => `<td>${v}</td>`).join('');

const everyone = (list: Entry[]) => {
  const flags = list.some(e => e.stats.captures || e.stats.returns),
    posts = list.some(e => e.stats.seized),
    // Where points are taken, that says more than the time on them.
    held = !posts && list.some(e => e.stats.held);
  return table(
    [
      S.player,
      S.kills,
      S.deaths,
      ...(flags ? [T.captures] : []),
      ...(posts ? [T.seized] : []),
      ...(held ? [T.held] : []),
      T.accuracy,
      T.headshots,
      T.damage,
      T.healed,
      T.collected,
      T.walls,
    ],
    list.map(
      ({ name, color, you, stats: s }) =>
        `<tr ${you ? 'class="you"' : ''}><td><i style="background:${color}"></i>${name}</td>${cells([
          whole(s.kills),
          whole(s.deaths),
          ...(flags ? [whole(s.captures)] : []),
          ...(posts ? [whole(s.seized)] : []),
          ...(held ? [clock(s.held)] : []),
          accuracy(s),
          whole(s.headshots),
          whole(s.damage),
          whole(s.healed),
          whole(s.picked + s.dug),
          whole(s.walls),
        ])}</tr>`,
    ),
  );
};

const guns = (s: Stats) =>
  table(
    [T.gun, T.shots, T.hits, T.accuracy, T.damage, S.kills],
    [
      ...(Object.keys(s.guns) as WeaponId[]).map(id => [WEAPONS[id].name, s.guns[id]] as const),
      [S.actions.melee, s.melee] as const,
    ].map(([name, g]) => {
      return `<tr ${g.shots ? '' : 'class="unused"'}><td>${name}</td>${cells([
        whole(g.shots),
        whole(g.hits),
        share(g.hits, g.shots),
        whole(g.damage),
        whole(g.kills),
      ])}</tr>`;
    }),
  );

const group = (title: string, rows: [string, string][]) =>
  `<section><h3>${title}</h3><dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></section>`;

const details = (s: Stats) => {
  const { shots, hits } = shotsOf(s);
  return `<div class="groups">${group(T.fighting, [
    [T.shots, whole(shots)],
    [T.hits, whole(hits)],
    [T.headshots, whole(s.headshots)],
    [T.damage, whole(s.damage)],
    [T.taken, whole(s.taken)],
    [T.streak, whole(s.streak)],
    [T.longest, s.longest ? metres(s.longest) : S.none],
  ])}${group(T.leadIn, [
    [T.picked, whole(s.picked)],
    [T.dug, whole(s.dug)],
    [T.leadShot, whole(s.leadShot)],
    [T.leadGuns, whole(s.leadGuns)],
    [T.leadWalls, whole(s.leadWalls)],
    [T.leadHeal, whole(s.healed)],
    [T.dumped, whole(s.dumped)],
  ])}${group(T.moving, [
    [T.distance, metres(s.distance)],
    [T.slides, whole(s.slides)],
    [T.walls, whole(s.walls)],
    ...(s.held ? [[T.held, clock(s.held)] as [string, string]] : []),
    ...(s.seized ? [[T.seized, whole(s.seized)] as [string, string]] : []),
    ...(s.captures ? [[T.captures, whole(s.captures)] as [string, string]] : []),
    ...(s.returns ? [[T.returns, whole(s.returns)] as [string, string]] : []),
    [T.time, clock(s.time)],
  ])}</div>`;
};

export const matchPage = (list: Entry[]) => {
  const you = list.find(e => e.you)!.stats;
  return `<div class="stats">${list.length > 1 ? everyone(list) : ''}
    ${Object.keys(you.badges ?? {}).length ? `<section><h3>${S.badges}</h3>${badgeRow(you.badges, true)}</section>` : ''}
    <section><h3>${T.yourGuns}</h3>${guns(you)}</section>${details(you)}</div>`;
};

export const careerPage = (c: Career) =>
  shotsOf(c.total).shots || c.matches
    ? `<div class="stats"><dl class="figures">${[
        [T.matches, whole(c.matches)],
        [T.wins, c.matches ? `${whole(c.wins)} (${share(c.wins, c.matches)})` : whole(c.wins)],
        [T.kd, (c.total.kills / Math.max(1, c.total.deaths)).toFixed(2)],
        [T.accuracy, accuracy(c.total)],
        [T.bestKills, whole(c.bestKills)],
      ]
        .map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`)
        .join('')}</dl>
      <section><h3>${T.yourGuns}</h3>${guns(c.total)}</section>${details(c.total)}
      <p class="aside">${S.careerNote}</p></div>`
    : `<div class="stats blank"><h3>${S.careerEmptyTitle}</h3><p>${S.careerEmpty}</p></div>`;
