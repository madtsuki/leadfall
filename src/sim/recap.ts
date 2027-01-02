import { DT } from './config';
import { shotsOf, type Stats } from './stats';
import type { World } from './world';

/** What a match says about how somebody plays. The order settles ties, so the hardest to come by are first. */
export const TITLES = [
  'runner',
  'spree',
  'reach',
  'flyer',
  'spoiler',
  'brink',
  'grudge',
  'roll',
  'taker',
  'holder',
  'deadeye',
  'hose',
  'close',
  'sidearm',
  'heads',
  'elusive',
  'steady',
  'builder',
  'opener',
  'patched',
  'slider',
  'mover',
  'heavy',
  'digger',
  'armed',
  'trigger',
  'scavenger',
] as const;
export type Title = (typeof TITLES)[number] | 'rounder' | 'late';
/** Why they have it: how many, and out of what or next to what. */
export interface Named {
  id: Title;
  n: number;
  of: number;
}
/** How a match went for somebody: better and better, the other way, the same throughout, back and forth, or no saying. */
export type Trend = 'up' | 'down' | 'even' | 'swing' | 'none';
/** Health taken from others and lost to them. */
export type Traded = [gave: number, took: number];
export interface Recap {
  titles: Named[];
  /** Nothing for bots, who play the same from start to finish. */
  course: {
    trend: Trend;
    first: Traded;
    last: Traded;
    /** The best quarter, from 0. */
    peak: number;
    /** Flags, points or falls into the melt had a say in it too. */
    more: boolean;
    /** Like the halves, for a dozen stretches at most. */
    bars: Traded[];
  } | null;
}

/** Seconds of fighting in a row, where nobody is out for good. Elsewhere each round is one. */
const EVERY = 15,
  /** More rows than this are joined two by two. */
  MOST = 40,
  BARS = 12,
  /** What a death costs, whoever or whatever caused it: as much as all your health. */
  DEATH = 100,
  CAPTURE = 100,
  GROUND = 35,
  /** Too little happened to say anything about a half with less than this in it. */
  LEAST = 200,
  /**
   * How much better or worse a half has to be, at the least, and next to what coin flips would do. Set so that one bot
   * in five or so gets better or worse: they play the same throughout, so all of that is luck.
   */
  SHIFT = 0.15,
  LUCK = 0.65,
  SWING = 0.25,
  /** Next to the average, to be known for it. */
  MORE = 1.15,
  /** Came in this long after the start. */
  LATE = 60;

/** Sums of these since the row before, or of several rows. */
type Row = [damage: number, taken: number, deaths: number, goals: number];
const totals = (s: Stats): Row => [
  s.damage,
  s.taken,
  s.deaths,
  s.captures * CAPTURE + (s.returns + s.seized) * GROUND + s.held,
];
const sum = (list: readonly Row[]): Row =>
  list.reduce<Row>((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]], [0, 0, 0, 0]);
const worth = ([damage, taken, deaths, goals]: Row) => {
  const gave = damage + goals,
    lost = Math.max(taken, deaths * DEATH);
  return { all: gave + lost, share: gave + lost ? gave / (gave + lost) : 0.5 };
};
const traded = (r: Row): Traded => [Math.round(r[0]), Math.round(r[1])];
/** Cuts a list into this many parts, as even as can be. */
const parts = (list: readonly Row[], n: number) =>
  Array.from({ length: n }, (_, i) =>
    sum(list.slice(Math.round((i * list.length) / n), Math.round(((i + 1) * list.length) / n))),
  );

/** Notes how everyone is doing every now and then, which is enough to tell afterwards how the match went for them. */
export class Pace {
  private rows: Row[][];
  private was: Row[];
  private late: boolean[];
  private live = 0;
  private every = EVERY;

  constructor(private w: World) {
    this.rows = w.players.map(() => []);
    this.was = w.stats.map(totals);
    this.late = w.players.map(() => false);
  }
  /** Somebody new sits here, whose numbers start over. */
  forget(p: number) {
    this.rows[p] = [];
    this.was[p] = totals(this.w.stats[p]);
    this.late[p] = this.w.time > LATE;
  }
  /** Once a step, after everything in it. */
  step() {
    const { w } = this;
    if (w.phase === 'live') {
      this.live += DT;
      if (w.comesBack && this.live >= this.every) this.cut();
    } else if (w.phase === 'over' && this.live) this.cut();
  }
  private cut(join = false) {
    this.live = 0;
    this.w.stats.forEach((s, p) => {
      const now = totals(s);
      const row = now.map((v, i) => v - this.was[p][i]) as Row,
        before = join && this.rows[p].pop();
      this.rows[p].push(before ? sum([before, row]) : row);
      this.was[p] = now;
    });
    if (this.rows.every(r => r.length <= MOST)) return;
    this.rows = this.rows.map(r => parts(r, Math.ceil(r.length / 2)));
    this.every *= 2;
  }
  /** The match is over. */
  finish(people: readonly boolean[]): Recap[] {
    // The last few seconds say nothing by themselves.
    if (this.live) this.cut(this.w.comesBack && this.live < this.every / 2);
    const titles = name(this.w.stats, people, this.late);
    return titles.map((t, p) => ({ titles: t, course: people[p] ? courseOf(this.rows[p]) : null }));
  }
}

export function courseOf(rows: readonly Row[]): NonNullable<Recap['course']> {
  const half = Math.floor(rows.length / 2),
    a = sum(rows.slice(0, half)),
    b = sum(rows.slice(rows.length - half)),
    first = worth(a),
    last = worth(b),
    quarters = parts(rows, 4).map(worth),
    out = {
      trend: 'even' as Trend,
      first: traded(a),
      last: traded(b),
      peak: quarters.reduce((best, q, i) => (q.share > quarters[best].share ? i : best), 0),
      more: false,
      bars: parts(rows, Math.min(rows.length, BARS)).map(traded),
    };
  if (rows.length < 4 || first.all < LEAST || last.all < LEAST) return { ...out, trend: 'none' };
  // A hundred traded is about one fight, and a fight can go either way: that much is luck.
  const both = (first.share * first.all + last.share * last.all) / (first.all + last.all),
    luck = Math.sqrt(both * (1 - both) * (DEATH / first.all + DEATH / last.all)),
    by = last.share - first.share;
  if (Math.abs(by) > Math.max(SHIFT, LUCK * luck)) {
    const plain = (r: Row) => worth([r[0], r[1], 0, 0]).share,
      seen = plain(b) - plain(a);
    return {
      ...out,
      trend: by > 0 ? 'up' : 'down',
      // The figures alone wouldn't show it.
      more: a[3] + b[3] > (a[0] + b[0]) / 2 || Math.sign(seen) !== Math.sign(by) || Math.abs(seen) < 0.05,
    };
  }
  const steps = quarters.slice(1).map((q, i) => q.share - quarters[i].share);
  if (
    rows.length >= 8 &&
    quarters.every(q => q.all >= LEAST) &&
    steps.every((d, i) => Math.abs(d) >= SWING && (!i || d > 0 !== steps[i - 1] > 0))
  )
    return { ...out, trend: 'swing' };
  return out;
}

/** What each title takes: how many, out of what, and how far past what is asked for that is. Null for less. */
type Rule = (s: Stats, all: readonly Stats[]) => [n: number, of: number, strength: number] | null;
const least = (n: number, bar: number, of = 0): ReturnType<Rule> => (n >= bar ? [n, of, n / bar] : null),
  mostly = (n: number, kills: number): ReturnType<Rule> =>
    n >= 3 && n * 2 >= kills ? [n, kills, (n / 3) * (n / kills)] : null,
  mean = (all: readonly Stats[], of: (s: Stats) => number) => all.reduce((n, s) => n + of(s), 0) / all.length;
/** A good deal more than usual. */
const more = (s: Stats, all: readonly Stats[], of: (s: Stats) => number, bar: number): ReturnType<Rule> => {
  const n = of(s),
    usual = mean(all, of);
  return n >= bar && n >= usual * MORE ? [n, usual, n / usual / MORE] : null;
};
const RULES: Record<(typeof TITLES)[number], Rule> = {
  runner: s => least(s.captures, 1),
  spree: ({ badges: b }) => least((b.triple ?? 0) + (b.quad ?? 0) + (b.frenzy ?? 0), 1),
  flyer: s => least(s.badges.airborne ?? 0, 2),
  brink: s => least(s.badges.closeCall ?? 0, 2),
  opener: s => least(s.badges.first ?? 0, 1),
  sidearm: s => mostly(s.guns.pistol.kills, s.kills),
  reach: s => least(s.badges.longShot ?? 0, 2),
  spoiler: s => least(s.badges.quenched ?? 0, 2),
  grudge: s => least(s.badges.payback ?? 0, 2),
  roll: s => least(s.streak, 4),
  taker: s => least(s.seized, 4),
  holder: s => least(s.held, 30),
  deadeye: s => mostly(s.guns.sniper.kills, s.kills),
  hose: s => mostly(s.guns.smg.kills, s.kills),
  close: s => mostly(s.guns.shotgun.kills + s.melee.kills, s.kills),
  heads: s => {
    const { hits } = shotsOf(s);
    return s.headshots >= 5 && s.headshots >= hits * 0.35
      ? [s.headshots, hits, s.headshots / hits / 0.35]
      : null;
  },
  elusive: (s, all) => {
    const usual = mean(all, q => q.deaths);
    return s.kills >= 2 && usual >= 1.5 && s.deaths <= usual / 2
      ? [s.deaths, usual, usual / 2 / Math.max(s.deaths, 0.5)]
      : null;
  },
  steady: s => {
    const { shots, hits } = shotsOf(s);
    return shots >= 20 && hits >= shots * 0.3 ? [hits, shots, hits / shots / 0.3] : null;
  },
  builder: s => least(s.walls, 4),
  patched: (s, all) => more(s, all, q => q.healed, 100),
  slider: (s, all) => more(s, all, q => q.slides, 10),
  mover: (s, all) => more(s, all, q => q.distance, 300),
  heavy: (s, all) => more(s, all, q => q.damage, 100),
  digger: (s, all) => more(s, all, q => q.dug, 60),
  armed: (s, all) => more(s, all, q => q.leadGuns, 150),
  trigger: (s, all) => more(s, all, q => shotsOf(q).shots, 40),
  scavenger: (s, all) => more(s, all, q => q.picked, 150),
};

/** Nobody shares a title. People choose first, and everyone has one before anyone gets a second. */
function name(all: readonly Stats[], people: readonly boolean[], late: readonly boolean[]): Named[][] {
  const out: Named[][] = all.map(() => []),
    gone = new Set<Title>(),
    claims = all
      .flatMap((s, p) =>
        TITLES.flatMap((id, rank) => {
          const got = RULES[id](s, all);
          return got ? { p, id, rank, n: got[0], of: got[1], strength: Math.min(3, got[2]) } : [];
        }),
      )
      .sort((a, b) => b.strength - a.strength || a.rank - b.rank || a.p - b.p);
  for (const turn of [true, false])
    for (const most of [1, 2])
      for (const { p, id, n, of } of claims) {
        if (people[p] !== turn || out[p].length >= most || gone.has(id)) continue;
        gone.add(id);
        out[p].push({ id, n: Math.round(n), of: Math.round(of * 10) / 10 });
      }
  return out.map((t, p) => (t.length ? t : [{ id: late[p] ? 'late' : 'rounder', n: 0, of: 0 }]));
}
