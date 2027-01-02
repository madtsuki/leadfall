import { bindsUi, cancelBinding } from './bindsUi';
import type { Career } from './sim/stats';
import { EARSHOT } from './net/voice';
import type { MicState } from './voice';
import { type Action, nameFor } from './binds';
import { padActions } from './pad';
import { badgeRow } from './badges';
import { careerPage, type Entry, headline, matchPage } from './statsUi';
import { always, dials, extrasOf, type Game, gameOf, GAMES, placeOf, places, toGame } from './games';
import { FOG, NIGHT } from './sim/config';
import {
  CHOICES,
  EXTRAS,
  load,
  RANGES,
  readGames,
  readTwists,
  type Settings,
  type Twist,
  TWISTS,
} from './settings';
import type { Hat } from './hats';
import { hatsUi } from './hatsUi';
import { feedbackUi } from './feedbackUi';
import { recapPage } from './recapUi';
import { playCard, watchButton } from './playsUi';
import { telling } from './telemetry';
import {
  breaks,
  cleanCode,
  cleanName,
  goalOf,
  matchRules,
  type MatchOptions,
  PARTY,
  QUICK,
  readOptions,
  type RoomState,
} from './net/protocol';
import type { Trouble } from './net/online';
import { fill, S } from './strings';

export interface Standing {
  id: number;
  name: string;
  color: string;
  kills: number;
  deaths: number;
  you: boolean;
}
export interface Report {
  title: string;
  sub: string;
  rows: Standing[];
  /** Everyone in the match, best first. Only you on the practice range. */
  stats: Entry[];
  /** Everyone's best moment once the match is over, the best first. */
  plays: { id: number; name: string; best: boolean; note: string }[];
}
interface Hooks {
  /** Plays back this player's best moment. */
  watch: (id: number) => void;
  save: () => void;
  /** Plays this kind of match behind the menu. */
  preview: (o: MatchOptions) => void;
  play: () => void;
  range: () => void;
  /** Starts the guided first run. */
  learn: () => void;
  /** Into fullscreen or out of it. */
  full: () => void;
  /** The action's button on a connected controller, or null without one. */
  pad: (a: Action) => string | null;
  resume: () => void;
  leave: () => void;
  sound: () => void;
  career: () => Career;
  /** How the game is running and what is on, to go with feedback. */
  state: () => Record<string, string | number | boolean>;
  voice: {
    state: () => MicState;
    /** Real people in the match or the room besides you, or null outside both. */
    people: () => { id: number; name: string; color: string; muted: boolean }[] | null;
    mute: (id: number, on: boolean) => void;
  };
  /** Pictures of these hats in the chosen color. */
  hats: (list: readonly Hat[], size: number) => string[];
  dress: () => void;
  online: () => void;
  quick: () => void;
  create: () => void;
  join: (code: string) => void;
  /** Asks the server for something in the room you are in. */
  room: {
    options: (o: Partial<MatchOptions>) => void;
    team: (t: number) => void;
    /** What the party is about to do. */
    aim: (o: { find?: boolean; games?: Game[]; twists?: Twist[] }) => void;
    find: (games: Game[], twists: Twist[]) => void;
    /** After the party into its match, and out of a match to the party's room. */
    follow: () => void;
    back: () => void;
    begin: () => void;
    leave: () => void;
  };
  /** Whether you came to this public match with a party, and lead it. */
  party: () => 'lead' | 'mate' | null;
}
/** How the end of an online match carries on. */
export interface After {
  /** Seconds until the next match, or 0 if none comes by itself. */
  next: number;
  /** You go back to your party then, instead of into another match. */
  home: boolean;
  /** There is a party's room to go back to. */
  room: boolean;
  go: () => void;
}

const el = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
type Pick = keyof typeof CHOICES;
type Value = string | number;
/** One choice out of a few, side by side. */
const radios = (name: string, list: readonly (readonly [Value, Value])[], now: unknown) =>
  `<div class="seg">${list
    .map(
      ([v, t]) =>
        `<label><input type="radio" name="${name}" value="${v}" ${v === now ? 'checked' : ''}><span data-name="${t}">${t}</span></label>`,
    )
    .join('')}</div>`;
const choices = (id: Pick, name: (v: Value) => Value, now: unknown) =>
  radios(
    id,
    (CHOICES[id] as readonly Value[]).map(v => [v, name(v)] as const),
    now,
  );
const row = (title: string, body: string) =>
  `<fieldset class="row"><legend>${title}</legend>${body}</fieldset>`;
const seg = (id: Pick, title: string, name: (v: Value) => Value, now: unknown) =>
  row(title, choices(id, name, now));
/** Numbers come back as numbers, 0 included. */
const valueOf = (i: HTMLInputElement) => (i.value !== '' && !isNaN(+i.value) ? +i.value : i.value);
const text = (k: string) => (S as unknown as Record<string, string>)[k];

const gameName = (s: MatchOptions) => text(`game_${gameOf(s)}`);
const placeName = (p: ReturnType<typeof placeOf>) =>
  text(`map_${p.map && p.value !== 'breakfloor' ? p.map : p.value}`);
/** What you do and what wins, in a sentence. `people`: others may play, not only bots. */
function gist(s: MatchOptions, people = false) {
  const g = gameOf(s);
  const n = {
    duel: s.rounds,
    ffa: breaks(s) ? s.teamRounds : s.kills,
    rounds: s.teamRounds,
    kills: s.teamKills,
    point: s.teamPoints,
    domination: s.teamHold,
    flag: s.teamFlags,
  }[g];
  const k =
    g === 'ffa' && breaks(s)
      ? 'ffaFloor'
      : g === 'flag' && n === 1
        ? 'flagOne'
        : g === 'duel' && people
          ? 'duelOnline'
          : g;
  return fill(text(`goal_${k}`), { n });
}
/** The rules as they are set, in a few words. */
const inShort = (s: MatchOptions) =>
  baseRules(s) +
  extrasOf(s)
    .map(e => text(`rule_${e}`))
    .join('');
function baseRules(s: MatchOptions) {
  const goal = goalOf(s),
    time = (n: number) => (n ? fill(S.rule_time, { n }) : S.rule_noTime);
  if (goal === 'rounds') return fill(S.rule_rounds, { n: s.mode === 'duel' ? s.rounds : s.teamRounds });
  if (goal === 'ffa') return fill(S.rule_kills, { n: s.kills, m: time(s.minutes) });
  const m = time(s.teamMinutes);
  if (goal === 'point') return fill(S.rule_points, { n: s.teamPoints, m });
  if (goal === 'domination') return fill(S.rule_hold, { n: s.teamHold, m });
  if (goal === 'flag') return fill(s.teamFlags === 1 ? S.rule_flag : S.rule_flags, { n: s.teamFlags, m });
  return fill(S.rule_kills, {
    n: s.teamKills,
    m: s.lives === 1 ? S.ruleLife : s.lives ? fill(S.ruleLives, { n: s.lives }) : m,
  });
}
const sizeOf = (s: MatchOptions) =>
  s.mode === 'duel'
    ? ''
    : s.mode === 'ffa'
      ? fill(S.playersN, { n: s.ffa })
      : Array(s.teams).fill(s.team).join('v');

/** What Quick match would play of this. */
const publicly = (g: Game) => readOptions(QUICK[g], load(null, false));
/** What that is about, against people. */
const publicGist = (g: Game) => gist(publicly(g), true);
/** Which rules were turned down for public matches, in a few words. */
const without = (twists: Twist[]) => {
  const off = TWISTS.filter(t => !twists.includes(t));
  return !off.length ? '' : off.length === TWISTS.length ? S.twistsNone : text(`twistNo_${off[0]}`);
};
/** The button that shows which public games are ticked and opens the list. `of`: how many there are to tick. */
const ticked = (games: Game[], twists: Twist[], of: number = GAMES.length) =>
  `<span><b>${
    games.length === of
      ? S.gamesAll
      : games.length === 1
        ? text(`game_${games[0]}`)
        : games.length
          ? fill(S.gamesSome, { n: games.length, of })
          : S.gamesNone
  }${games.length ? without(twists) : ''}</b><small>${
    games.length === of
      ? S.gamesAllNote
      : games.length === 1
        ? publicGist(games[0])
        : games.length
          ? games.map(g => text(`game_${g}`)).join(', ')
          : S.gamesNoneNote
  }</small></span>`;
/** What was ticked for public matches, and how to hear of changes to it. */
interface Wanted {
  games: Game[];
  twists: Twist[];
  party: boolean;
  changed: (games: Game[], last: Game | null) => void;
  twisted: (twists: Twist[]) => void;
}
/** Every public game with what it is about, to tick as many as you like, and the rules that may come with them. */
function gamesPage({ games, twists, party, changed, twisted }: Wanted) {
  const root = el(`<div class="ticks"><div class="lead"><p>${party ? S.gamesNoteParty : S.gamesNote}</p>
      <button class="btn" type="button"></button></div>
      <fieldset><legend class="unseen">${S.gamesTitle}</legend>${GAMES.map(g => {
        const off = party && g === 'duel';
        return `<label><input type="checkbox" value="${g}" ${games.includes(g) && !off ? 'checked' : ''} ${off ? 'disabled' : ''}><span><i></i><b>${text(`game_${g}`)}</b><small>${off ? S.gamesDuelOff : publicGist(g)}</small></span></label>`;
      }).join('')}</fieldset>
      <fieldset class="twists"><legend>${S.twistsTitle}</legend><p>${party ? S.twistsNoteParty : S.twistsNote}</p>${TWISTS.map(
        t =>
          `<label><input type="checkbox" value="${t}" ${twists.includes(t) ? 'checked' : ''}><span><i></i><b>${text(`opt_${t}`)}</b><small>${DIAL[t]![0]}</small></span></label>`,
      ).join('')}</fieldset></div>`);
  const extra = [...root.querySelectorAll<HTMLInputElement>('.twists input')],
    boxes = [...root.querySelectorAll('input')].filter(b => !b.disabled && !extra.includes(b)),
    all = root.querySelector('button')!;
  const name = () => (all.textContent = boxes.every(b => b.checked) ? S.gamesClear : S.gamesTickAll);
  // What can't be played with a party is kept for when you are alone again.
  const tell = (last: Game | null) => {
    name();
    const kept = party && games.includes('duel') ? ['duel'] : [];
    changed(readGames([...kept, ...boxes.filter(b => b.checked).map(b => b.value)]), last);
  };
  name();
  all.addEventListener('click', () => {
    const on = !boxes.every(b => b.checked);
    for (const b of boxes) b.checked = on;
    tell(null);
  });
  root.addEventListener('change', e => {
    e.stopPropagation();
    const b = e.target as HTMLInputElement;
    if (extra.includes(b)) return twisted(readTwists(extra.filter(x => x.checked).map(x => x.value)));
    tell(b.checked ? (b.value as Game) : null);
  });
  return root;
}

/** The rows under the games. There are as many whatever is picked, so nothing ever moves. */
function lobby(s: MatchOptions, people: boolean) {
  const place = placeOf(s),
    note =
      place.value === 'new' && s.mode !== 'duel' && !places(s).some(p => p.value === 'made')
        ? 'big'
        : place.value;
  return `${
    s.mode === 'duel'
      ? `<div class="row"><span>${S.players}</span><span class="fixed">${people ? S.pairOnline : S.pair}</span></div>`
      : s.mode === 'ffa'
        ? seg('ffa', S.players, v => v, s.ffa)
        : `<div class="row"><span>${S.teamsRow}</span><div class="sizes"><fieldset><legend class="unseen">${S.teamsRow}</legend>${choices('teams', v => v, s.teams)}</fieldset><span>${S.teamsOf}</span><fieldset><legend class="unseen">${S.teamsOfFull}</legend>${choices('team', v => v, s.team)}</fieldset></div></div>`
  }
  <div class="where">${row(
    S.map,
    radios(
      'place',
      places(s).map(p => [p.value, placeName(p)] as const),
      place.value,
    ),
  )}<p>${text(`mapNote_${note}`)}</p></div>
  ${seg('skill', S.skill, v => text(String(v)), s.skill)}`;
}

/** Game, size, map and bots, in the order they decide each other. */
function setup(s: MatchOptions, people: boolean, changed: (o: Partial<MatchOptions>) => void) {
  const root = el(`<div class="setup">
    <fieldset class="games"><legend class="unseen">${S.game}</legend>${GAMES.map(
      g =>
        `<label><input type="radio" name="game" value="${g}" ${g === gameOf(s) ? 'checked' : ''}><span>${text(`game_${g}`)}</span></label>`,
    ).join('')}</fieldset>
    <p class="gist" aria-live="polite"></p>
    <div class="rows"></div></div>`);
  const rows = root.querySelector<HTMLElement>('.rows')!;
  const paint = () => {
    root.querySelector('.gist')!.textContent = gist(s, people);
    rows.innerHTML = lobby(s, people);
  };
  paint();
  root.addEventListener('change', e => {
    e.stopPropagation();
    const i = e.target as HTMLInputElement,
      o: Partial<MatchOptions> =
        i.name === 'game'
          ? toGame(s, i.value as Game)
          : i.name === 'place'
            ? places(s).find(p => p.value === i.value)!.set
            : { [i.name]: valueOf(i) };
    Object.assign(s, o);
    paint();
    // Redrawn under the keyboard: put it back where it was.
    if (i.name !== 'game') rows.querySelector<HTMLElement>(`[name=${i.name}]:checked`)?.focus();
    changed(o);
  });
  return root;
}

const DIAL: Partial<Record<Pick, [note: string, name?: (v: Value) => Value]>> = {
  rounds: [S.optRoundsNote],
  teamRounds: [S.optRoundsNote],
  kills: [S.optKillsNote],
  teamKills: [S.optTeamKillsNote],
  teamPoints: [S.optTeamPointsNote],
  teamHold: [S.optTeamHoldNote],
  teamFlags: [S.optTeamFlagsNote],
  lives: [S.optLivesNote, v => v || S.endless],
  fog: [fill(S.optFogNote, { n: FOG.far }), v => text(`extra_${v}`)],
  nightfall: [fill(S.optNightfallNote, { n: NIGHT.far }), v => text(`extra_${v}`)],
  alloys: [S.optAlloysNote, v => text(`extra_${v}`)],
  stay: [S.optStayNote, v => fill(S.seconds, { n: v })],
};
DIAL.respawn = DIAL.teamRespawn = [S.optRespawnNote, v => fill(S.seconds, { n: v })];
DIAL.minutes = DIAL.teamMinutes = [S.optMinutesNote, v => (v ? fill(S.limit, { n: v }) : S.noLimit)];

/** The rules of the game that is picked, and no other: first what can be changed, then what always holds. */
function rulesOf(s: MatchOptions, changed: (o: Partial<MatchOptions>) => void) {
  const root = el('<div class="dials"></div>');
  const paint = () => {
    const facts = always(s);
    root.innerHTML = `${dials(s)
      .map(k => {
        const [note, name = v => v] = DIAL[k]!;
        return `<fieldset class="dial"><legend>${text(`opt_${k}`)}</legend><small>${note}</small>${choices(k, name, s[k])}</fieldset>`;
      })
      .join('')}
      <section class="always"><h3>${S.alwaysTitle}</h3><ul>${facts.map(k => `<li>${(S.always as Record<string, string>)[k]}</li>`).join('')}</ul></section>`;
  };
  paint();
  root.addEventListener('change', e => {
    e.stopPropagation();
    const i = e.target as HTMLInputElement,
      o = { [i.name]: valueOf(i) } as Partial<MatchOptions>;
    Object.assign(s, o);
    if (['lives', ...EXTRAS].includes(i.name)) {
      // Limited lives bring a rule of their own, and a single one takes one away. The extras bring theirs too.
      paint();
      root.querySelector<HTMLElement>(`[name=${i.name}]:checked`)?.focus();
    }
    changed(o);
  });
  return Object.assign(root, { paint });
}

/** Milliseconds a panel after a match takes nothing: at least, since the last press, and at most. */
const SETTLE = { least: 1000, quiet: 600, most: 3000 };
/** Pages can't open or link to this address, so the player has to paste it. Only Chrome and Edge have one. */
const RESTART = /Edg\//.test(navigator.userAgent)
  ? 'edge://restart'
  : /Chrome\//.test(navigator.userAgent)
    ? 'chrome://restart'
    : '';
const notice = () =>
  `<div class="notice"><b>${S.softwareTitle}</b>${
    RESTART
      ? `${fill(S.software, { address: RESTART })}<button class="btn quiet" id="restart" aria-live="polite">${fill(S.copyAddress, { address: RESTART })}</button>`
      : S.softwareOther
  }</div>`;

/** Every screen outside play: one side panel, and one sheet, for settings or stats, that opens over whatever is there. */
export class Menus {
  private side: HTMLElement | null = null;
  private sheet: HTMLElement | null = null;
  private opener: HTMLElement | null = null;
  private tab = 'keys';

  constructor(
    private root: HTMLElement,
    private saved: Settings,
    private on: Hooks,
  ) {
    addEventListener('keydown', e => {
      if (e.code === 'Escape' && this.sheet) {
        e.stopImmediatePropagation();
        this.closeSheet();
      }
    });
    for (const t of ['keydown', 'pointerdown'] as const)
      addEventListener(t, () => this.stir(), { capture: true });
    const b = el(
      `<button class="btn full" type="button"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7 2H2v5M13 2h5v5M7 18H2v-5M13 18h5v-5"/></svg></button>`,
    );
    b.hidden = !document.fullscreenEnabled;
    b.addEventListener('click', () => {
      this.on.sound();
      this.on.full();
    });
    const name = () => {
      const t = document.fullscreenElement ? S.fullscreenOff : S.fullscreenOn;
      b.setAttribute('aria-label', t);
      b.title = t;
      b.classList.toggle('in', !!document.fullscreenElement);
    };
    name();
    document.addEventListener('fullscreenchange', name);
    document.body.append(b);
    if (!telling) return;
    const write = el(
      `<button class="btn write" type="button" aria-label="${S.feedback}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11h-9l-4 4v-4H4z"/></svg><span>${S.feedback}</span></button>`,
    );
    write.classList.toggle('alone', b.hidden);
    write.addEventListener('click', () => {
      this.on.sound();
      this.openFeedback();
    });
    document.body.append(write);
  }
  /** Only a finger to play with: nothing here can start a match. */
  private get fingers() {
    return matchMedia('(hover: none) and (pointer: coarse)').matches && this.on.pad('fire') === null;
  }
  private noPlay(...list: string[]) {
    if (!this.fingers) return;
    for (const q of list)
      for (const b of this.side!.querySelectorAll<HTMLButtonElement>(q)) b.disabled = true;
    this.problem(S.needsMouse);
  }

  close() {
    this.closeSheet(false);
    this.root.replaceChildren();
    this.side = null;
  }

  /** The open panel leads back into the match, and no sheet is over it. */
  get canResume() {
    return !this.sheet && !!this.side?.querySelector('#go');
  }

  /** Width the side panel covers, so the view behind it can centre in what is left. */
  get covers() {
    const w = this.side?.offsetWidth ?? 0;
    return w < innerWidth * 0.6 ? w : 0;
  }

  /** `focus`: the button that has the keyboard from the start, or null when players may still be fighting. */
  private show(html: string, focus: string | null, acts: Record<string, () => void>) {
    this.closeSheet(false);
    const s = el(html);
    for (const [q, f] of Object.entries(acts))
      s.querySelector(q)?.addEventListener('click', () => {
        this.on.sound();
        f();
      });
    this.side = s;
    this.root.replaceChildren(s);
    if (focus) s.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    else this.settle(s);
    return s;
  }

  /**
   * For panels that come up in the middle of a fight. They take nothing until the keys from it have gone quiet, and
   * then no button has the focus, so a jump or a shot too many never starts the next match.
   */
  private settle(s: HTMLElement) {
    const from = performance.now();
    this.stirred = from;
    s.inert = true;
    s.tabIndex = -1;
    s.classList.add('settling');
    const wait = window.setInterval(() => {
      const now = performance.now(),
        ready = now - from > SETTLE.least && now - this.stirred > SETTLE.quiet;
      if (s.isConnected && !ready && now - from < SETTLE.most) return;
      clearInterval(wait);
      s.inert = false;
      s.classList.remove('settling');
      if (s.isConnected) s.focus({ preventScroll: true });
    }, 50);
  }
  private stirred = 0;
  /** Something was pressed. */
  stir() {
    this.stirred = performance.now();
  }

  /** What can be played with has changed: the first screen may say so. */
  again() {
    if (this.side?.classList.contains('home') && !this.sheet && !this.side.inert) this.home();
  }

  // ---------------------------------------------------------------- home

  /** Set when the browser is drawing without the graphics card. */
  software = false;

  home(focus = '.play') {
    const s = this.saved;
    const side = this.show(
      `<main class="side home">
        <header><h1>${S.title}</h1><p>${S.tagline}</p></header>
        <form id="setup">
          <div class="row last"><span id="rulesOf">${S.rules}</span><button class="btn quiet rules" id="rules" type="button" aria-describedby="rulesOf"></button></div>
        </form>
        <div class="foot">
          ${!s.taught && !this.on.career().matches && !this.fingers ? `<section class="intro"><div><b>${S.learnTitle}</b><p>${S.learnNote}</p></div><button class="btn dark" id="learn" type="button">${S.learnGo}</button><button class="btn quiet" id="later" type="button">${S.learnNo}</button></section>` : ''}
          ${this.software ? notice() : ''}
          <p class="problem" role="alert"></p>
          <div class="plays"><button class="btn main play" type="submit" form="setup"><i></i><span>${S.play}</span></button><button class="btn dark" type="button" id="online">${S.playOnline}</button></div>
          <nav><button class="btn" id="range">${S.range}</button><button class="btn" id="stats">${S.stats}</button><button class="btn" id="settings">${S.settings}</button></nav>
        </div>
      </main>`,
      focus,
      {
        '#range': this.on.range,
        '#learn': this.on.learn,
        '#later': () => {
          s.taught = true;
          this.on.save();
          side.querySelector('.intro')!.remove();
          side.querySelector<HTMLElement>('.play')!.focus();
        },
        '#online': this.on.online,
        '#rules': () => this.rules(),
        '#stats': () => this.openStats(),
        '#settings': () => this.openSettings(),
      },
    );
    const copy = side.querySelector<HTMLButtonElement>('#restart');
    copy?.addEventListener('click', async () => {
      this.on.sound();
      const ok = await navigator.clipboard.writeText(RESTART).then(
        () => true,
        () => false,
      );
      copy.textContent = ok ? S.copied : fill(S.copyFailed, { address: RESTART });
    });
    const short = () => (side.querySelector('#rules')!.textContent = inShort(s));
    short();
    side.querySelector('form')!.prepend(
      setup(s, false, () => {
        short();
        this.on.sound();
        this.on.save();
        this.on.preview(s);
      }),
    );
    this.on.preview(s);
    // On the button, not the form: some game portals block forms. Pressing Enter in a form also clicks this.
    side.querySelector('.play')!.addEventListener('click', e => {
      e.preventDefault();
      this.on.sound();
      this.on.play();
    });
    this.noPlay('.play', '#online', '#range');
  }

  /** The rules of the picked game, in the same panel, so the match behind stays in view. */
  private rules() {
    const s = this.saved;
    const side = this.show(
      `<main class="side ruled"><header><h2>${gameName(s)}</h2><p></p></header>
        <div class="foot"><button class="btn dark" id="back" type="button">${S.back}</button></div></main>`,
      '.none',
      { '#back': () => this.home('#rules') },
    );
    const say = () => (side.querySelector('header p')!.textContent = gist(s));
    say();
    side.querySelector('header')!.after(
      rulesOf(s, () => {
        say();
        this.on.sound();
        this.on.save();
        this.on.preview(s);
      }),
    );
    side.querySelector<HTMLElement>('input:checked')!.focus({ preventScroll: true });
  }

  /** The Play button is the progress bar, so nothing moves while a map is built. */
  building(done: number) {
    const b = this.side?.querySelector<HTMLElement>('.play');
    if (!b) return;
    this.problem('');
    this.side!.inert = true;
    b.classList.add('busy');
    b.querySelector('span')!.textContent = S.building;
    b.querySelector('i')!.style.transform = `scaleX(${done})`;
  }
  buildFailed() {
    const b = this.side?.querySelector<HTMLElement>('.play');
    if (!b) return;
    this.side!.inert = false;
    b.classList.remove('busy');
    b.querySelector('span')!.textContent = S.tryAgain;
    this.problem(S.buildFailed);
    b.focus();
  }
  problem(t: string) {
    const p = this.side?.querySelector('.problem');
    if (p) p.textContent = t;
  }

  // ---------------------------------------------------------------- online

  /** The way in: a quick match, a new room, or someone else's. */
  online(code = '', trouble?: Trouble) {
    const s = this.saved;
    const side = this.show(
      `<main class="side online">
        <header><h2>${S.playOnline}</h2><p>${S.onlineNote}</p></header>
        <form>
          <label class="field"><span>${S.yourName}</span><input id="name" maxlength="16" autocomplete="nickname" spellcheck="false" placeholder="${S.player}"></label>
          <button class="btn quiet rules match" id="games" type="button">${ticked(s.quick, s.twists)}</button>
          <button class="btn main play" type="submit"><i></i><span>${S.quickMatch}</span></button>
          <p class="problem" role="alert"></p>
        </form>
        <section class="friends"><h3>${S.withFriends}</h3>
          <form class="code"><label class="unseen" for="code">${S.roomCode}</label><input id="code" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="${S.roomCode}"><button class="btn ${code ? 'asked' : ''}" id="join" type="submit">${S.join}</button></form>
          <button class="btn" id="create" type="button">${S.createRoom}</button>
        </section>
        <nav class="one"><button class="btn" id="back">${S.back}</button></nav>
      </main>`,
      code ? '#join' : '.play',
      { '#back': this.on.leave, '#create': this.on.create },
    );
    const name = side.querySelector<HTMLInputElement>('#name')!,
      box = side.querySelector<HTMLInputElement>('#code')!;
    this.on.preview(publicly(s.quick[0] ?? 'ffa'));
    side.querySelector('#games')!.addEventListener('click', () => {
      this.on.sound();
      const show = () => {
        side.querySelector('#games')!.innerHTML = ticked(s.quick, s.twists);
        this.on.save();
      };
      this.openGames({
        games: s.quick,
        twists: s.twists,
        party: false,
        changed: (games, last) => {
          s.quick = games;
          if (games.length) this.problem('');
          this.on.preview(publicly(last ?? games[0] ?? 'ffa'));
          show();
        },
        twisted: twists => {
          s.twists = twists;
          show();
        },
      });
    });
    name.value = s.name;
    box.value = code;
    name.addEventListener('change', () => {
      name.value = s.name = cleanName(name.value);
      this.on.save();
    });
    box.addEventListener('input', () => {
      // A whole link pasted in works too.
      const at = /[?&]room=([a-z0-9]+)/i.exec(box.value);
      box.value = cleanCode(at ? at[1] : box.value);
    });
    // Clicks, not form submits, for the same reason as the Play button.
    side.querySelector('.play')!.addEventListener('click', e => {
      e.preventDefault();
      this.on.sound();
      if (!s.quick.length) return this.problem(S.trouble.noGames);
      this.on.quick();
    });
    side.querySelector('#join')!.addEventListener('click', e => {
      e.preventDefault();
      this.on.sound();
      if (box.value.length === 5) return this.on.join(box.value);
      this.problem(S.trouble.codeShort);
      box.focus();
    });
    if (trouble) this.problem(S.trouble[trouble]);
    if (trouble === 'name') name.select();
    if (trouble) return;
    this.noPlay('.play', '#join', '#create');
  }
  /** Which public games to look for. */
  private openGames(w: Wanted) {
    this.openSheet(S.gamesTitle, [], 'games', () =>
      gamesPage({
        ...w,
        changed: (games, last) => {
          this.on.sound();
          w.changed(games, last);
        },
        twisted: twists => {
          this.on.sound();
          w.twisted(twists);
        },
      }),
    );
    this.sheet!.querySelector('.sheet')!.classList.add('small', 'fit');
  }
  /** While the server answers. Nothing moves, and nothing else can be pressed. */
  connecting() {
    const b = this.side?.querySelector<HTMLElement>('.play');
    if (!b) return;
    this.problem('');
    this.side!.inert = true;
    b.classList.add('busy', 'wait');
    b.querySelector('span')!.textContent = S.connecting;
  }

  private inRoom: RoomState | null = null;
  private nextAt = 0;
  /** The party comes next, not another match. */
  private nextHome = false;
  private clock = 0;
  /** Who is here and what will be played. Called again on every change, it only redraws what is inside. */
  room(r: RoomState, trouble?: Trouble) {
    const fresh = !this.inRoom || !this.side?.classList.contains('room');
    this.inRoom = r;
    // A party of more than one never plays a duel in public.
    const many = r.players.length > 1,
      fit = many ? r.games.filter(g => g !== 'duel') : r.games,
      find = !r.open && r.find;
    this.on.preview(find ? publicly(fit[0] ?? 'ffa') : r.options);
    if (fresh) this.show('<main class="side room"></main>', '.none', {});
    const side = this.side!,
      at = side.contains(document.activeElement) ? document.activeElement! : null,
      held = at?.id ? `#${at.id}` : at?.matches('[name=aim]') ? '[name=aim]:checked' : '',
      mine = r.host === r.you,
      me = r.players.find(p => p.id === r.you)!,
      host = r.players.find(p => p.id === r.host),
      { players, teams } = matchRules(r.options),
      each = players / teams,
      left = players - r.players.length,
      sides = r.options.mode === 'teams' && !find,
      busy = r.phase === 'building',
      // Others of the party are in a public match, and you are here.
      behind = !r.open && !!host?.out,
      choosing = mine && !r.open && !behind && r.phase === 'lobby',
      // Why this can't be started, if it can't.
      stuck = !choosing
        ? ''
        : find
          ? r.players.length > PARTY
            ? fill(S.partyTooBig, { n: PARTY })
            : fit.length
              ? ''
              : r.games.length
                ? S.trouble.partyDuel
                : S.trouble.noGames
          : left < 0
            ? S.trouble.tooSmall
            : '',
      // Named and colored as they will be for you in the match, where your own team always comes first.
      as = (t: number) => this.sideOf(r, t);
    const line = (p: RoomState['players'][0]) =>
      `<li class="${p.id === r.you ? 'you' : ''} ${p.here ? '' : 'away'}"><span>${p.name}</span>${
        !p.here
          ? `<small>${S.away}</small>`
          : p.out
            ? `<small>${S.inMatch}</small>`
            : r.open
              ? p.mate && p.id !== r.you
                ? `<small>${S.mate}</small>`
                : ''
              : p.id === r.host
                ? `<small>${S.host}</small>`
                : ''
      }</li>`;
    const list = sides
      ? Array.from({ length: teams }, (_, t) => {
          const here = r.players.filter(p => p.team === t),
            can = t !== me.team && here.length < each && r.phase === 'lobby';
          return `<div class="squad" style="--c:var(--team${as(t)});--seats:${Math.min(each, 7 - teams - (teams > 2 ? 2 : 0))}"><h3>${S.teamNames[as(t)]}<small>${here.length}/${each}</small>${
            can ? `<button class="btn quiet" id="team${t}" type="button">${S.moveHere}</button>` : ''
          }</h3><ul>${here.map(line).join('')}</ul></div>`;
        }).join('')
      : `<ul class="all">${r.players.map(line).join('')}</ul>`;
    // Redrawn whenever anyone comes or goes, which must not scroll it back to the top.
    const scrolled = side.querySelector('.who')?.scrollTop ?? 0;
    side.innerHTML = `
      <header><h2>${r.open ? S.openRoom : fill(S.room, { code: `<b>${r.code}</b>` })}</h2><p>${
        r.open ? S.onlineNote : mine ? S.roomNote : fill(S.roomNoteGuest, { name: host?.name ?? '' })
      }</p></header>
      ${r.open ? '' : `<button class="btn" id="copy" type="button" aria-live="polite">${this.framed ? S.copyCode : S.copyLink}</button>`}
      ${
        r.open
          ? ''
          : `<fieldset class="aim" ${choosing ? '' : 'disabled'}><legend class="unseen">${S.aim}</legend>${radios(
              'aim',
              [
                ['find', S.aimFind],
                ['own', S.aimOwn],
              ],
              r.find ? 'find' : 'own',
            )}</fieldset>`
      }
      <div class="who">${list}<p>${
        find
          ? many
            ? S.partyNote
            : S.partyAlone
          : left > 1
            ? fill(S.botsFill.many, { n: left })
            : left === 1
              ? S.botsFill.one
              : left
                ? ''
                : S.botsFill.none
      }</p></div>
      <div class="stack">
        <p class="talk"></p>
        <p class="problem" role="alert">${stuck}</p>
        <div class="${choosing ? '' : 'told'}">${
          choosing
            ? `<button class="btn quiet rules match" id="${find ? 'games' : 'match'}" type="button">${find ? ticked(fit, r.twists, GAMES.length - (many ? 1 : 0)) : this.summary(r.options)}</button>`
            : `<div class="match">${
                // Between public matches the next game isn't picked yet: it will be one of those you ticked.
                // Your leader's ticks, even those a party can't play: there is nothing for you to put right.
                find
                  ? ticked(fit.length ? fit : r.games, r.twists, GAMES.length - (many ? 1 : 0))
                  : r.next
                    ? ticked(r.games, r.twists)
                    : this.summary(r.options)
              }</div>`
        }</div>
        ${
          choosing
            ? `<button class="btn main play" id="begin" type="button" ${stuck ? 'disabled' : ''}><i></i><span>${find ? S.findMatch : S.startMatch}</span></button>`
            : behind && !r.waits
              ? `<button class="btn main" id="follow" type="button">${S.follow}</button>`
              : `<p class="waiting ${busy || (r.open && !r.next) ? 'work' : ''}" role="status">${
                  behind
                    ? r.home
                      ? S.followDuel
                      : S.followWaits
                    : busy || (r.open && !r.next)
                      ? S.building
                      : r.open
                        ? fill(r.home ? S.homeIn : S.nextIn, { n: r.next })
                        : r.phase === 'playing'
                          ? S.matchOn
                          : fill(S.waitingHost, { name: host?.name ?? '' })
                }</p>`
        }
        <div class="pair"><button class="btn" id="settings" type="button">${S.settings}</button>${
          r.open ? this.wayOut() : `<button class="btn" id="leave" type="button">${S.leaveRoom}</button>`
        }</div>
      </div>`;
    side.querySelector('.who')!.scrollTop = scrolled;
    const act = (q: string, f: () => void) =>
      side.querySelector(q)?.addEventListener('click', () => {
        this.on.sound();
        f();
      });
    act('#copy', () => void this.copy(r.code));
    act('#match', () => this.openMatch({ ...r.options }));
    act('#begin', () => (find ? this.on.room.find(r.games, r.twists) : this.on.room.begin()));
    act('#games', () =>
      this.openGames({
        games: r.games,
        twists: r.twists,
        party: many,
        changed: games => this.on.room.aim({ games }),
        twisted: twists => this.on.room.aim({ twists }),
      }),
    );
    act('#follow', this.on.room.follow);
    act('#back', this.on.room.back);
    side.querySelector('.aim')?.addEventListener('change', e => {
      this.on.sound();
      this.on.room.aim({ find: (e.target as HTMLInputElement).value === 'find' });
    });
    if (r.open && r.next) this.count(r.next, !!r.home);
    act('#settings', () => this.openSettings());
    act('#leave', this.on.room.leave);
    for (let t = 0; t < teams; t++) act(`#team${t}`, () => this.on.room.team(t));
    if (this.sheet) this.opener = side.querySelector<HTMLElement>('#match, #games, #settings');
    else
      (
        (held && side.querySelector<HTMLElement>(held)) ||
        side.querySelector<HTMLElement>('#begin:enabled, #copy, #leave, #back')
      )?.focus({ preventScroll: true });
    if (trouble) this.problem(S.trouble[trouble]);
  }
  /** Out of a public match: for a party, to its own room, and the leader takes everyone along. */
  private wayOut() {
    const party = this.on.party();
    return party
      ? `<button class="btn" id="back" type="button">${party === 'lead' ? S.partyBack : S.backToRoom}</button>`
      : `<button class="btn" id="leave" type="button">${S.leave}</button>`;
  }
  /** Inside another site's frame the page's own address is no use to a friend. */
  private framed = window.top !== window;
  private async copy(code: string) {
    const b = this.side?.querySelector('#copy'),
      what = this.framed ? code : `${location.origin}${location.pathname}?room=${code}`,
      ok = await navigator.clipboard?.writeText(what).then(
        () => true,
        () => false,
      );
    if (!b) return;
    b.textContent = ok ? S.copyDone : fill(S.copyBad, { code });
    setTimeout(() => b.isConnected && ok && (b.textContent = this.framed ? S.copyCode : S.copyLink), 1800);
  }
  private summary(o: MatchOptions) {
    const size = sizeOf(o);
    return `<span><b>${gameName(o)}${size && `, ${size}`}</b><small>${placeName(placeOf(o))}, ${inShort(o)}</small></span>`;
  }
  leftRoom() {
    this.inRoom = null;
  }
  /** Named for you: your own team always comes first. */
  private sideOf(r: RoomState, team: number) {
    const mine = r.players.find(p => p.id === r.you)?.team ?? 0;
    return team === mine ? 0 : team === 0 ? mine : team;
  }
  /** The others in the room, or null outside one. */
  roomPeople() {
    const r = this.inRoom;
    return (
      r?.players
        .filter(p => p.id !== r.you)
        .map(({ id, name, team }) => ({
          id,
          name,
          color: r.options.mode === 'teams' ? `var(--team${this.sideOf(r, team)})` : 'var(--soft)',
        })) ?? null
    );
  }

  private talked = '';
  /** Every frame in a room: who is speaking, or how to. The line is always there, so nothing moves. */
  talk(you: boolean, ids: number[], mic: MicState, key: string) {
    const line = this.side?.querySelector<HTMLElement>('.talk');
    if (!line) return;
    const names =
        this.on.voice
          .people()
          ?.filter(p => ids.includes(p.id))
          .map(p => p.name) ?? [],
      live = this.saved.voice && (you || names.length > 0),
      warn = this.saved.voice && !live && (mic === 'blocked' || mic === 'none'),
      says = !this.saved.voice
        ? S.voiceOff
        : live
          ? [...(you ? [S.you] : []), ...names].join(', ')
          : warn
            ? mic === 'blocked'
              ? S.talkBlocked
              : S.micNone
            : mic === 'asking'
              ? S.micState.asking
              : this.saved.mic === 'always'
                ? S.talkOpen
                : fill(S.talkHold, { key });
    const now = `${live}|${warn}|${says}`;
    if (now === this.talked && line.childElementCount) return;
    this.talked = now;
    line.classList.toggle('live', live);
    line.classList.toggle('warn', warn);
    line.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="1" width="5" height="9" rx="2.5"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5V15" fill="none"/></svg><span></span>`;
    line.querySelector('span')!.textContent = says;
  }

  private strip: HTMLElement | null = null;
  /** A line over the match, for news that needs nothing from you. */
  news(t: string) {
    this.strip?.remove();
    this.strip = t ? el(`<p class="news" role="status">${t}</p>`) : null;
    if (this.strip) document.body.append(this.strip);
  }

  // ---------------------------------------------------------------- pause and results

  private report(r: Report) {
    const rows = r.rows
      .map(
        q =>
          `<tr ${q.you ? 'class="you"' : ''}><td><i style="background:${q.color}"></i>${q.name}</td><td>${q.kills}</td><td>${q.deaths}</td>${r.plays.length ? `<td>${watchButton(r.plays.find(p => p.id === q.id))}</td>` : ''}</tr>`,
      )
      .join('');
    // With only two there is no table, so both are listed.
    const shown = r.rows.length ? r.plays.filter(p => p.best) : r.plays;
    return `<header><h2>${r.title}</h2><p>${r.sub}</p></header>
      ${shown.length ? `<div class="moments">${shown.map(playCard).join('')}</div>` : ''}
      ${r.rows.length ? `<div class="roll"><table><thead><tr><th>${S.player}</th><th>${S.kills}</th><th>${S.deaths}</th>${r.plays.length ? `<th><span class="unseen">${S.bestMoment}</span></th>` : ''}</tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      ${headline(r.stats.find(e => e.you)!.stats)}<div class="got">${badgeRow(r.stats.find(e => e.you)!.stats.badges)}</div>`;
  }
  /** Makes the buttons that play back best moments work. */
  private watchable(s: HTMLElement) {
    for (const b of s.querySelectorAll<HTMLElement>('[data-watch]'))
      b.addEventListener('click', () => {
        this.on.sound();
        this.on.watch(Number(b.dataset.watch));
      });
    return s;
  }
  /** Whose best moment is on its way, or -1. */
  watching(id: number) {
    for (const b of this.side?.querySelectorAll<HTMLElement>('[data-watch]') ?? [])
      b.classList.toggle('wait', b.dataset.watch === String(id));
  }
  /** Newer numbers for the open menu, without moving anything or taking the keyboard. */
  refresh(r: Report) {
    this.shown = r;
    const fresh = el(`<div>${this.report(r)}</div>`);
    for (const q of ['.roll', '.figures', '.got']) {
      const was = this.side?.querySelector(q),
        now = fresh.querySelector(q);
      if (was && now) was.replaceWith(now);
    }
  }
  private shown: Report | null = null;
  /** `learn`: on the practice range, where the basics can be gone over again. */
  paused(r: Report, learn = false) {
    this.shown = r;
    this.show(
      `<div class="side" role="dialog" aria-modal="true" aria-label="${r.title}">${this.report(r)}
        <div class="stack"><button class="btn main" id="go">${S.resume}</button><div class="pair"><button class="btn" id="stats">${S.matchStats}</button><button class="btn" id="settings">${S.settings}</button></div>${learn ? `<button class="btn" id="learn">${S.learn}</button>` : ''}${this.wayOut()}</div></div>`,
      '#go',
      {
        '#back': this.on.room.back,
        '#learn': this.on.learn,
        '#go': this.on.resume,
        '#stats': () => this.openStats(this.shown!.stats),
        '#settings': () => this.openSettings(),
        '#leave': this.on.leave,
      },
    );
  }
  /** Online, the next match or the room comes after. */
  over(r: Report, after: After) {
    this.watchable(
      this.show(
        `<div class="side" role="dialog" aria-modal="true" aria-label="${r.title}">${this.report(r)}
        <div class="stack"><p class="talk"></p>${
          after.next
            ? `<p class="waiting" role="timer">${fill(after.home ? S.homeIn : S.nextIn, { n: after.next })}</p>`
            : after.room
              ? `<button class="btn main" id="go">${S.backToRoom}</button>`
              : ''
        }<div class="pair"><button class="btn" id="stats">${r.stats[0].recap ? S.recapStats : S.matchStats}</button>${this.wayOut()}</div></div></div>`,
        null,
        {
          '#go': after.go,
          '#back': this.on.room.back,
          '#stats': () => this.openStats(r.stats),
          '#leave': this.on.leave,
        },
      ),
    );
    if (after.next) this.count(after.next, after.home);
  }
  /** Counts down to the next public match, or to going back to the party, on whichever panel says so. */
  private count(next: number, home: boolean) {
    clearInterval(this.clock);
    this.nextAt = performance.now() + next * 1000;
    this.nextHome = home;
    const p = this.side!.querySelector('.waiting')!;
    this.clock = window.setInterval(() => {
      if (!p.isConnected) return clearInterval(this.clock);
      this.tellNext();
    }, 200);
  }
  /** In the panel, and in the stats over it. */
  private tellNext() {
    const left = Math.max(0, Math.ceil((this.nextAt - performance.now()) / 1000)),
      p = this.side!.querySelector('.waiting')!,
      over = this.sheet?.querySelector('.soon');
    p.textContent = left
      ? fill(this.nextHome ? S.homeIn : S.nextIn, { n: left })
      : this.nextHome
        ? S.homeNow
        : S.building;
    p.classList.toggle('work', !left);
    if (over) over.textContent = p.textContent;
  }
  /** The server's word on when that is, which changes when the room goes into another. */
  nextIn(next: number, home: boolean) {
    if (next && this.side?.querySelector('[role=timer]')) this.count(next, home);
  }
  ended(r: Report) {
    this.watchable(
      this.show(
        `<div class="side" role="dialog" aria-modal="true" aria-label="${r.title}">${this.report(r)}
        <form class="stack"><button class="btn main play" type="submit"><i></i><span>${S.rematch}</span></button><div class="pair"><button class="btn" type="button" id="stats">${r.stats[0].recap ? S.recapStats : S.matchStats}</button><button class="btn" type="button" id="leave">${S.menu}</button></div><p class="problem" role="alert"></p></form></div>`,
        null,
        { '#stats': () => this.openStats(r.stats), '#leave': this.on.leave },
      ),
    )
      .querySelector('.play')!
      .addEventListener('click', e => {
        e.preventDefault();
        this.on.sound();
        this.on.play();
      });
  }

  /** The end of the guided run. */
  taught(duel: () => void, stay: () => void) {
    this.show(
      `<div class="side" role="dialog" aria-modal="true" aria-label="${S.taughtTitle}"><header><h2>${S.taughtTitle}</h2><p>${S.taughtNote}</p></header>
        <div class="stack"><button class="btn main" id="duel">${S.taughtDuel}</button><div class="pair"><button class="btn" id="go">${S.taughtStay}</button><button class="btn" id="leave">${S.menu}</button></div></div></div>`,
      null,
      { '#duel': duel, '#go': stay, '#leave': this.on.leave },
    );
  }

  /** The game can't draw at all. */
  fatal(title: string, body: string) {
    this.show(
      `<div class="side" role="alert"><header><h2>${title}</h2><p>${body}</p></header><div class="stack"><button class="btn main" id="reload">${S.reload}</button></div></div>`,
      '#reload',
      { '#reload': () => location.reload() },
    );
  }

  // ---------------------------------------------------------------- sheets over the panel

  openStats(match?: Entry[]) {
    const recap = match?.every(e => e.recap),
      tabs = [
        ...(recap ? [['recap', S.tabRecap]] : []),
        ...(match ? [['match', S.tabMatch]] : []),
        ['career', S.tabCareer],
      ];
    this.openSheet(S.stats, tabs, tabs[0][0], id =>
      id === 'recap'
        ? recapPage(match!, this.on.sound)
        : el(id === 'match' ? matchPage(match!) : careerPage(this.on.career())),
    );
    // The countdown in the panel is out of sight now.
    if (!this.side?.querySelector('[role=timer]')) return;
    const head = this.sheet!.querySelector('header')!;
    head.classList.add('timed');
    head.querySelector('.done')!.before(el('<span class="soon"></span>'));
    this.tellNext();
  }

  /** Everything about a room's match at once: what is played on the left, its rules on the right. */
  private openMatch(s: MatchOptions) {
    const tell = (o: Partial<MatchOptions>) => {
      this.on.sound();
      this.on.room.options(o);
    };
    this.openSheet(S.matchSettings, [], 'match', () => {
      const page = el('<div class="whole"></div>'),
        rules = rulesOf(s, o => {
          page.querySelector('.gist')!.textContent = gist(s, true);
          tell(o);
        });
      page.append(
        setup(s, true, o => {
          rules.paint();
          tell(o);
        }),
        rules,
      );
      return page;
    });
  }

  openSettings() {
    const tabs = [
      ['keys', S.tabKeys],
      ['mouse', S.tabMouse],
      ['screen', S.tabScreen],
      ['sound', S.tabVoice],
      ['hat', S.tabHat],
    ];
    this.openSheet(S.settings, tabs, this.tab, id => {
      this.tab = id;
      if (id === 'hat') return hatsUi(this.saved, this.on);
      if (id === 'sound') return this.voicePage();
      return id === 'keys' ? bindsUi(this.saved, this.on.save) : this.page(id);
    });
  }

  private openFeedback() {
    const done = (t: string) => (this.sheet!.querySelector('.done')!.textContent = t);
    this.openSheet(S.feedbackTitle, [], 'feedback', () =>
      feedbackUi({
        sound: this.on.sound,
        state: this.on.state,
        sent: yes => done(yes ? S.done : S.cancel),
      }),
    );
    this.sheet!.querySelector('.sheet')!.classList.add('small');
    done(S.cancel);
    this.sheet!.querySelector('textarea')!.focus();
  }

  private openSheet(title: string, tabs: string[][], first: string, build: (id: string) => HTMLElement) {
    this.opener = document.activeElement as HTMLElement | null;
    const wrap =
      el(`<div class="shade"><section class="sheet" role="dialog" aria-modal="true" aria-label="${title}">
      <header><h2>${title}</h2>
        <div class="tabs" ${tabs.length ? 'role="tablist"' : ''}>${tabs.map(([id, t]) => `<button role="tab" type="button" data-tab="${id}" data-name="${t}">${t}</button>`).join('')}</div>
        <button class="btn quiet done" type="button">${S.done}</button></header>
      <div class="page" ${tabs.length ? 'role="tabpanel"' : ''}></div></section></div>`);
    wrap.querySelector('.done')!.addEventListener('click', () => {
      this.on.sound();
      this.closeSheet();
    });
    wrap.addEventListener('mousedown', e => {
      if (e.target === wrap) this.closeSheet();
    });
    const list = [...wrap.querySelectorAll<HTMLButtonElement>('[data-tab]')];
    const open = (id: string) => {
      cancelBinding();
      for (const b of list) {
        const now = b.dataset.tab === id;
        b.setAttribute('aria-selected', String(now));
        b.tabIndex = now ? 0 : -1;
      }
      const page = wrap.querySelector<HTMLElement>('.page')!;
      page.replaceChildren(build(id));
      page.scrollTop = 0;
    };
    for (const b of list) {
      b.addEventListener('click', () => {
        this.on.sound();
        open(b.dataset.tab!);
      });
      b.addEventListener('keydown', e => {
        const d = e.code === 'ArrowRight' ? 1 : e.code === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        const n = list[(list.indexOf(b) + d + list.length) % list.length];
        open(n.dataset.tab!);
        n.focus();
      });
    }
    open(first);
    if (this.side) this.side.inert = true;
    this.sheet = wrap;
    this.root.append(wrap);
    (
      list.find(b => b.dataset.tab === first) ?? wrap.querySelector<HTMLElement>('input:checked, .done')
    )?.focus();
  }
  private closeSheet(refocus = true) {
    cancelBinding();
    if (!this.sheet) return;
    this.sheet.remove();
    this.sheet = null;
    if (this.side) this.side.inert = false;
    if (refocus) this.opener?.focus();
  }

  /** Repaints the voice page when the microphone or the people change. */
  voiceNews: () => void = () => {};
  private voicePage() {
    const p = this.page('sound');
    p.classList.add('voice');
    const state = el(`<p class="mic-state" role="status"></p>`),
      people = el(`<section class="people"></section>`);
    p.append(state, people);
    const paint = () => {
      const s = this.on.voice.state(),
        list = this.on.voice.people();
      p.classList.toggle('off', !this.saved.voice);
      for (const i of p.querySelectorAll<HTMLInputElement>('input:not([name=voice], [name=volume])'))
        i.disabled = !this.saved.voice;
      state.textContent = this.saved.voice ? S.micState[s] : '';
      state.classList.toggle('warn', s === 'blocked' || s === 'none');
      people.hidden = !list || !this.saved.voice;
      people.innerHTML = `<h3>${S.voicePeople}</h3>${
        list?.length
          ? `<ul>${list
              .map(
                q =>
                  `<li><i style="background:${q.color}"></i><span>${q.name}</span><button type="button" class="btn quiet" data-id="${q.id}" aria-pressed="${q.muted}">${q.muted ? S.muted : S.mute}</button></li>`,
              )
              .join('')}</ul>`
          : `<p>${S.voiceAlone}</p>`
      }`;
    };
    people.addEventListener('click', e => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-id]');
      if (!b) return;
      this.on.sound();
      this.on.voice.mute(Number(b.dataset.id), b.getAttribute('aria-pressed') !== 'true');
      paint();
      people.querySelector<HTMLElement>(`[data-id="${b.dataset.id}"]`)?.focus();
    });
    p.addEventListener('input', paint);
    this.voiceNews = () => p.isConnected && paint();
    paint();
    return p;
  }

  /** What each button does on the controller that is plugged in. */
  private pads() {
    if (this.on.pad('fire') === null) return `<p>${S.padNone}</p>`;
    return `<dl>${padActions()
      .map(
        a => `<div><dt>${a === 'forward' ? S.groupMove : S.actions[a]}</dt><dd>${this.on.pad(a)}</dd></div>`,
      )
      .join('')}</dl>`;
  }

  /** Its key works with the settings open too, so the choice there follows. */
  perfNews() {
    const i = this.sheet?.querySelector<HTMLInputElement>(`[name=perf][value=${this.saved.perf}]`);
    if (i) i.checked = true;
  }

  private page(id: string) {
    const s = this.saved;
    const slider = (k: keyof typeof RANGES, note: string, step = 0.05) => {
      const [lo, hi] = RANGES[k];
      return `<label class="slide"><span>${text(k)}<small>${note}</small></span><input type="range" name="${k}" min="${lo}" max="${hi}" step="${step}" value="${s[k]}"><output></output></label>`;
    };
    const check = (k: 'invert' | 'pistolWhenOut' | 'voice', note: string) =>
      `<label class="switch"><span>${text(k)}<small>${note}</small></span><input type="checkbox" role="switch" name="${k}" ${s[k] ? 'checked' : ''}></label>`;
    const pick = (k: 'theme' | 'quality' | 'cross' | 'crossColor' | 'perf', note: string, pre: string) =>
      `<div class="pick"><span>${text(k)}${note && `<small>${note}</small>`}</span>${seg(k, text(k), v => text(`${pre}_${v}`), s[k])}</div>`;
    const p = el(
      `<div class="opts">${
        id === 'mouse'
          ? slider('sensitivity', S.sensitivityNote) +
            slider('aimSensitivity', S.aimSensitivityNote) +
            check('invert', S.invertNote) +
            check('pistolWhenOut', S.pistolWhenOutNote) +
            `<div class="sight" aria-hidden="true">${'<div><div class="cross"><i class="t"></i><i class="b"></i><i class="l"></i><i class="r"></i><i class="d"></i></div></div>'.repeat(3)}</div>` +
            pick('cross', S.crossNote, 'cross') +
            pick('crossColor', '', 'color') +
            slider('crossSize', '') +
            `<section class="pads"><h3>${S.controller}</h3>${this.pads()}</section>` +
            slider('padLook', S.padLookNote)
          : id === 'sound'
            ? slider('volume', '') +
              check('voice', S.voiceNote) +
              `<div class="pick"><span>${S.mic}<small>${fill(S.micNote, { m: EARSHOT })}</small></span>${seg('mic', S.mic, v => fill(text(`mic_${v}`), { key: nameFor(this.saved.binds, 'talk') || S.aKey }), s.mic)}</div>` +
              slider('voiceVolume', S.voiceVolumeNote)
            : pick('theme', S.themeNote, 'theme') +
              slider('fov', S.fovNote, 1) +
              (document.fullscreenEnabled
                ? `<div class="pick"><span>${S.fullscreen}<small>${S.fullscreenNote}</small></span><button class="btn quiet" type="button" id="full"></button></div>`
                : '') +
              slider('shake', S.shakeNote) +
              pick('quality', S.qualityNote, 'q') +
              pick('perf', S.perfNote, 'perf')
      }</div>`,
    );
    const paint = (i: HTMLInputElement) => {
      const k = i.name as keyof typeof RANGES,
        [lo, hi] = RANGES[k],
        v = s[k];
      i.style.setProperty('--at', `${((v - lo) / (hi - lo)) * 100}%`);
      i.nextElementSibling!.textContent =
        k === 'fov'
          ? `${v}°`
          : ['volume', 'shake', 'voiceVolume', 'crossSize'].includes(k)
            ? `${Math.round(v * 100)}%`
            : v.toFixed(2);
    };
    const ranges = [...p.querySelectorAll<HTMLInputElement>('input[type=range]')];
    ranges.forEach(paint);
    const full = p.querySelector<HTMLElement>('#full');
    if (full) {
      const say = () => (full.textContent = document.fullscreenElement ? S.fullscreenOff : S.fullscreenOn);
      say();
      full.addEventListener('click', () => this.on.full());
      const heard = () =>
        full.isConnected ? say() : document.removeEventListener('fullscreenchange', heard);
      document.addEventListener('fullscreenchange', heard);
    }
    const sights = p.querySelectorAll<HTMLElement>('.sight .cross');
    const aim = () =>
      sights.forEach(c => {
        c.dataset.shape = s.cross;
        c.dataset.color = s.crossColor;
        c.style.setProperty('--size', String(s.crossSize));
      });
    aim();
    p.addEventListener('input', e => {
      const i = e.target as HTMLInputElement,
        out = s as unknown as Record<string, unknown>;
      if (i.type === 'range') {
        out[i.name] = Number(i.value);
        paint(i);
      } else out[i.name] = i.type === 'checkbox' ? i.checked : i.value;
      aim();
      this.on.save();
    });
    p.addEventListener('change', e => {
      if ((e.target as HTMLInputElement).name === 'volume') this.on.sound();
    });
    return p;
  }
}
