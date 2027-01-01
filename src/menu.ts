import { bindsUi, cancelBinding } from './bindsUi';
import type { Career } from './sim/stats';
import { EARSHOT } from './net/voice';
import type { MicState } from './voice';
import { type Action, nameFor } from './binds';
import { badgeRow } from './badges';
import { careerPage, type Entry, headline, matchPage } from './statsUi';
import { CHOICES, RANGES, type Settings } from './settings';
import type { Hat } from './hats';
import { hatsUi } from './hatsUi';
import {
  breaks,
  cleanCode,
  cleanName,
  goalOf,
  mapOf,
  type MatchOptions,
  matchRules,
  type RoomState,
} from './net/protocol';
import type { Trouble } from './net/online';
import { fill, S } from './strings';

export interface Standing {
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
}
interface Hooks {
  save: () => void;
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
  voice: {
    state: () => MicState;
    /** Real people in the match besides you, or null outside one. */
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
    begin: () => void;
    leave: () => void;
  };
}
/** How the end of an online match carries on. */
export interface After {
  /** Seconds until the next match, or 0 for going back to the room. */
  next: number;
  go: () => void;
}

const el = (html: string) => {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild as HTMLElement;
};
type Pick = keyof typeof CHOICES;
const seg = (
  id: Pick,
  title: string,
  name: (v: string | number) => string | number,
  now: unknown,
  extra = '',
) => `
  <fieldset class="row" ${extra}><legend>${title}</legend><div class="seg">${(
    CHOICES[id] as readonly (string | number)[]
  )
    .map(
      v =>
        `<label><input type="radio" name="${id}" value="${v}" ${v === now ? 'checked' : ''}><span data-name="${name(v)}">${name(v)}</span></label>`,
    )
    .join('')}</div></fieldset>`;
/** Numbers come back as numbers, 0 included. */
const valueOf = (i: HTMLInputElement) => (i.value !== '' && !isNaN(+i.value) ? +i.value : i.value);
const text = (k: string) => (S as unknown as Record<string, string>)[k];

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

  /** Width the side panel covers, so the view behind it can centre in what is left. */
  get covers() {
    const w = this.side?.offsetWidth ?? 0;
    return w < innerWidth * 0.6 ? w : 0;
  }

  private show(html: string, focus: string, acts: Record<string, () => void>) {
    this.closeSheet(false);
    const s = el(html);
    for (const [q, f] of Object.entries(acts))
      s.querySelector(q)?.addEventListener('click', () => {
        this.on.sound();
        f();
      });
    this.side = s;
    this.root.replaceChildren(s);
    s.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    return s;
  }

  /** What can be played with has changed: the first screen may say so. */
  again() {
    if (this.side?.querySelector('.modes') && !this.sheet && !this.side.inert) this.home();
  }

  // ---------------------------------------------------------------- home

  private sync = () => {};

  /** The map made for a lobby like this, by name. */
  private field = (v: string | number, s: MatchOptions) =>
    text(`map_${v === 'made' ? (mapOf({ ...s, field: 'made' }) ?? 'none') : v}`);
  /** The biggest lobbies have no map made for them. The row stays, so nothing below it moves, and shows what you get. */
  private paintField(root: HTMLElement, s: MatchOptions) {
    // One life and rounds come with a floor that breaks. What was picked before is kept for other maps.
    const fixed = s.mode === 'teams' && breaks(s),
      goals = root.querySelectorAll<HTMLInputElement>('[name=goal]');
    for (const g of goals) {
      g.disabled = fixed && g.value !== 'rounds';
      g.checked = g.value === (fixed ? 'rounds' : s.goal);
      g.closest('label')!.title = g.disabled ? S.goalFixed : '';
    }
    const [made, , fresh] = root.querySelectorAll<HTMLInputElement>('[name=field]');
    if (!made) return;
    made.disabled = !mapOf({ ...s, field: 'made' });
    const tag = made.nextElementSibling as HTMLElement;
    tag.textContent = tag.dataset.name = this.field('made', s);
    if (s.field === 'new' || (s.field === 'made' && made.disabled)) fresh.checked = true;
    else if (s.field === 'made') made.checked = true;
  }

  /** Set when the browser is drawing without the graphics card. */
  software = false;

  home() {
    const s = this.saved;
    const side = this.show(
      // What every mode has comes first and stays put. What only some have goes under it, into empty space.
      `<main class="side home">
        <header><h1>${S.title}</h1><p>${S.tagline}</p></header>
        <form id="setup">
          <fieldset class="modes"><legend class="unseen">${S.mode}</legend>${CHOICES.mode
            .map(
              m =>
                `<label><input type="radio" name="mode" value="${m}" ${m === s.mode ? 'checked' : ''}><span><b>${text(m)}</b><small>${text(`${m}Note`)}</small></span></label>`,
            )
            .join('')}</fieldset>
          ${seg('map', S.map, v => text(`map_${v}`), s.map, 'data-for="duel"')}
          ${seg('field', S.map, v => this.field(v, s), s.field, 'data-for="made"')}
          ${seg('skill', S.skill, v => text(String(v)), s.skill)}
          <div class="row"><span id="rulesOf">${S.rules}</span><button class="btn quiet rules" id="rules" type="button" aria-describedby="rulesOf"></button></div>
          ${seg('ffa', S.players, String, s.ffa, 'data-for="ffa"')}
          ${seg('goal', S.goal, v => text(`goal_${v}`), s.goal, 'data-for="teams"')}
          ${seg('teams', S.teamCount, String, s.teams, 'data-for="teams"')}
          ${seg('team', S.teamSize, String, s.team, 'data-for="teams"')}
        </form>
        <div class="foot">
          ${!s.taught && !this.on.career().matches && !this.fingers ? `<section class="intro"><div><b>${S.learnTitle}</b><p>${S.learnNote}</p></div><button class="btn dark" id="learn" type="button">${S.learnGo}</button><button class="btn quiet" id="later" type="button">${S.learnNo}</button></section>` : ''}
          ${this.software ? notice() : ''}
          <p class="problem" role="alert"></p>
          <div class="plays"><button class="btn main play" type="submit" form="setup"><i></i><span>${S.play}</span></button><button class="btn dark" type="button" id="online">${S.playOnline}</button></div>
          <nav><button class="btn" id="range">${S.range}</button><button class="btn" id="stats">${S.stats}</button><button class="btn" id="settings">${S.settings}</button></nav>
        </div>
      </main>`,
      '.play',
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
        '#rules': () => this.openRules(),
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
    const say = (m: string, t: string) => (side.querySelector(`[value=${m}] + span small`)!.textContent = t);
    const sync = (this.sync = () => {
      side
        .querySelectorAll<HTMLElement>('[data-for]')
        .forEach(r => (r.hidden = r.dataset.for === 'made' ? s.mode === 'duel' : r.dataset.for !== s.mode));
      this.paintField(side, s);
      say('duel', fill(S.duelNote, { n: s.rounds }));
      const goal = goalOf(s),
        // Every mode's own line, whichever one is picked.
        ffaFloor = s.field === 'breakfloor';
      say('ffa', ffaFloor ? fill(S.ffaNote_rounds, { n: s.teamRounds }) : fill(S.ffaNote, { n: s.kills }));
      const team = ffaFloor ? 'rounds' : s.goal;
      say(
        'teams',
        fill(text(`teamsNote_${team}`), {
          sizes: Array(s.teams).fill(s.team).join('v'),
          n: { rounds: s.teamRounds, kills: s.teamKills, point: s.teamPoints, flag: s.teamFlags }[team],
        }),
      );
      side.querySelector('#rules')!.textContent =
        goal === 'ffa'
          ? fill(S.rulesFfa, { n: s.kills, s: s.respawn })
          : goal === 'kills'
            ? s.lives === 1
              ? fill(S.rulesOneLife, { n: s.teamKills })
              : fill(s.lives ? S.rulesLives : S.rulesFfa, { n: s.teamKills, l: s.lives, s: s.teamRespawn })
            : goal === 'point'
              ? fill(S.rulesPoint, { n: s.teamPoints, s: s.stay })
              : goal === 'flag'
                ? fill(s.teamFlags === 1 ? S.rulesFlagOne : S.rulesFlag, { n: s.teamFlags, s: s.teamRespawn })
                : fill(S.rulesRounds, { n: s.mode === 'duel' ? s.rounds : s.teamRounds });
    });
    sync();
    side.addEventListener('change', e => {
      const i = e.target as HTMLInputElement;
      (s as unknown as Record<string, unknown>)[i.name] = valueOf(i);
      this.on.sound();
      this.on.save();
      sync();
    });
    // On the button, not the form: some game portals block forms. Pressing Enter in a form also clicks this.
    side.querySelector('.play')!.addEventListener('click', e => {
      e.preventDefault();
      this.on.sound();
      this.on.play();
    });
    this.noPlay('.play', '#online', '#range');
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
          ${seg('quick', S.quickFor, v => text(`quick_${v}`), s.quick)}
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
    side.addEventListener('change', e => {
      const i = e.target as HTMLInputElement;
      if (i.name !== 'quick') return;
      s.quick = valueOf(i) as Settings['quick'];
      this.on.sound();
      this.on.save();
    });
    // Clicks, not form submits, for the same reason as the Play button.
    side.querySelector('.play')!.addEventListener('click', e => {
      e.preventDefault();
      this.on.sound();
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
  private clock = 0;
  /** Who is here and what will be played. Called again on every change, it only redraws what is inside. */
  room(r: RoomState, trouble?: Trouble) {
    const fresh = !this.inRoom || !this.side?.classList.contains('room');
    this.inRoom = r;
    if (fresh) this.show('<main class="side room"></main>', '.none', {});
    const side = this.side!,
      held = side.contains(document.activeElement) ? document.activeElement!.id : '',
      mine = r.host === r.you,
      me = r.players.find(p => p.id === r.you)!,
      host = r.players.find(p => p.id === r.host),
      { players, teams } = matchRules(r.options),
      each = players / teams,
      left = players - r.players.length,
      sides = r.options.mode === 'teams',
      busy = r.phase === 'building',
      // Named and colored as they will be for you in the match, where your own team always comes first.
      as = (t: number) => (t === me.team ? 0 : t === 0 ? me.team : t);
    const line = (p: RoomState['players'][0]) =>
      `<li class="${p.id === r.you ? 'you' : ''} ${p.here ? '' : 'away'}"><span>${p.name}</span>${
        p.here ? (p.id === r.host && !r.open ? `<small>${S.host}</small>` : '') : `<small>${S.away}</small>`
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
      <div class="who">${list}<p>${left > 1 ? fill(S.botsFill.many, { n: left }) : left ? S.botsFill.one : S.botsFill.none}</p></div>
      <div class="stack">
        <p class="problem" role="alert"></p>
        <div class="row"><span id="matchOf">${S.matchSettings}</span>${
          mine && !r.open && r.phase === 'lobby'
            ? `<button class="btn quiet rules" id="match" type="button" aria-describedby="matchOf">${this.summary(r.options)}</button>`
            : `<span class="set">${this.summary(r.options)}</span>`
        }</div>
        ${
          mine && !r.open && !busy
            ? `<button class="btn main play" id="begin" type="button"><i></i><span>${S.startMatch}</span></button>`
            : `<p class="waiting ${busy ? 'work' : ''}" role="status">${
                busy
                  ? S.building
                  : r.open
                    ? S.building
                    : r.phase === 'playing'
                      ? S.matchOn
                      : fill(S.waitingHost, { name: host?.name ?? '' })
              }</p>`
        }
        <div class="pair"><button class="btn" id="settings" type="button">${S.settings}</button><button class="btn" id="leave" type="button">${S.leaveRoom}</button></div>
      </div>`;
    side.querySelector('.who')!.scrollTop = scrolled;
    const act = (q: string, f: () => void) =>
      side.querySelector(q)?.addEventListener('click', () => {
        this.on.sound();
        f();
      });
    act('#copy', () => void this.copy(r.code));
    act('#match', () => this.openRules({ ...r.options }, o => this.on.room.options(o)));
    act('#begin', this.on.room.begin);
    act('#settings', () => this.openSettings());
    act('#leave', this.on.room.leave);
    for (let t = 0; t < teams; t++) act(`#team${t}`, () => this.on.room.team(t));
    if (this.sheet) this.opener = side.querySelector<HTMLElement>('#match, #settings');
    else
      (
        (held && side.querySelector<HTMLElement>(`#${held}`)) ||
        side.querySelector<HTMLElement>('#begin, #copy, #leave')
      )?.focus({ preventScroll: true });
    if (trouble) this.problem(S.trouble[trouble]);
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
    return o.mode === 'duel'
      ? `${S.duel}, ${fill(S.rulesRounds, { n: o.rounds }).toLowerCase()}`
      : o.mode === 'ffa'
        ? `${S.ffa}, ${(breaks(o) ? fill(S.rulesRounds, { n: o.teamRounds }) : fill(S.ffaStart, { n: o.kills })).toLowerCase()}`
        : `${Array(o.teams).fill(o.team).join('v')}, ${text(`goal_${breaks(o) ? 'rounds' : o.goal}`).toLowerCase()}`;
  }
  leftRoom() {
    this.inRoom = null;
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
          `<tr ${q.you ? 'class="you"' : ''}><td><i style="background:${q.color}"></i>${q.name}</td><td>${q.kills}</td><td>${q.deaths}</td></tr>`,
      )
      .join('');
    return `<header><h2>${r.title}</h2><p>${r.sub}</p></header>
      ${r.rows.length ? `<div class="roll"><table><thead><tr><th>${S.player}</th><th>${S.kills}</th><th>${S.deaths}</th></tr></thead><tbody>${rows}</tbody></table></div>` : ''}
      ${headline(r.stats.find(e => e.you)!.stats)}<div class="got">${badgeRow(r.stats.find(e => e.you)!.stats.badges)}</div>`;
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
        <div class="stack"><button class="btn main" id="go">${S.resume}</button><div class="pair"><button class="btn" id="stats">${S.matchStats}</button><button class="btn" id="settings">${S.settings}</button></div>${learn ? `<button class="btn" id="learn">${S.learn}</button>` : ''}<button class="btn" id="leave">${S.leave}</button></div></div>`,
      '#go',
      {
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
    clearInterval(this.clock);
    this.nextAt = performance.now() + after.next * 1000;
    const left = () => Math.max(0, Math.ceil((this.nextAt - performance.now()) / 1000));
    const side = this.show(
      `<div class="side" role="dialog" aria-modal="true" aria-label="${r.title}">${this.report(r)}
        <div class="stack">${
          after.next
            ? `<p class="waiting" role="timer">${fill(S.nextIn, { n: left() })}</p>`
            : `<button class="btn main" id="go">${S.backToRoom}</button>`
        }<div class="pair"><button class="btn" id="stats">${S.matchStats}</button><button class="btn" id="leave">${S.leave}</button></div></div></div>`,
      after.next ? '#stats' : '#go',
      { '#go': after.go, '#stats': () => this.openStats(r.stats), '#leave': this.on.leave },
    );
    if (!after.next) return;
    const p = side.querySelector('.waiting')!;
    this.clock = window.setInterval(() => {
      if (!p.isConnected) return clearInterval(this.clock);
      p.textContent = left() ? fill(S.nextIn, { n: left() }) : S.building;
      p.classList.toggle('work', !left());
    }, 200);
  }
  ended(r: Report) {
    this.show(
      `<div class="side" role="dialog" aria-modal="true" aria-label="${r.title}">${this.report(r)}
        <form class="stack"><button class="btn main play" type="submit"><i></i><span>${S.rematch}</span></button><div class="pair"><button class="btn" type="button" id="stats">${S.matchStats}</button><button class="btn" type="button" id="leave">${S.menu}</button></div><p class="problem" role="alert"></p></form></div>`,
      '.play',
      { '#stats': () => this.openStats(r.stats), '#leave': this.on.leave },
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
      '#duel',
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
    const tabs = match
      ? [
          ['match', S.tabMatch],
          ['career', S.tabCareer],
        ]
      : [['career', S.tabCareer]];
    this.openSheet(S.stats, tabs, tabs[0][0], id =>
      el(id === 'match' ? matchPage(match!) : careerPage(this.on.career())),
    );
  }

  /** What it takes to win, per mode. With `room`, everything else about the match too. */
  private openRules(s: MatchOptions = this.saved, room?: (o: Partial<MatchOptions>) => void) {
    const pick = (k: Pick, note: string, name: (v: string | number) => string | number = String) =>
      `<div class="pick"><span>${text(`opt_${k}`)}<small>${note}</small></span>${seg(k, text(`opt_${k}`), name, (s as unknown as Record<string, unknown>)[k])}</div>`;
    const back = () =>
      pick('teamRespawn', S.optRespawnNote, v => fill(S.seconds, { n: v })) +
      pick('teamMinutes', S.optMinutesNote, v => (v ? fill(S.limit, { n: v }) : S.noLimit));
    const pages: Record<string, () => string> = {
      duel: () => pick('rounds', S.optRoundsNote),
      ffa: () =>
        pick('kills', S.optKillsNote) +
        pick('respawn', S.optRespawnNote, v => fill(S.seconds, { n: v })) +
        pick('minutes', S.optMinutesNote, v => (v ? fill(S.limit, { n: v }) : S.noLimit)),
      rounds: () => pick('teamRounds', S.optRoundsNote),
      kills: () =>
        pick('teamKills', S.optTeamKillsNote) + pick('lives', S.optLivesNote, v => v || S.endless) + back(),
      point: () =>
        pick('teamPoints', S.optTeamPointsNote) +
        pick('stay', S.optStayNote, v => fill(S.seconds, { n: v })) +
        back(),
      flag: () => pick('teamFlags', S.optTeamFlagsNote) + back(),
    };
    const main = () =>
      pick('mode', '', v => text(`quick_${v}`)) +
      (s.mode === 'duel'
        ? pick('map', '', v => text(`map_${v}`))
        : pick('field', '', v => this.field(v, s))) +
      pick('skill', '', v => text(String(v))) +
      (s.mode === 'duel'
        ? ''
        : s.mode === 'ffa'
          ? pick('ffa', '')
          : pick('goal', '', v => text(`goal_${v}`)) + pick('teams', '') + pick('team', ''));
    const now = () => (s.mode === 'duel' ? 'duel' : goalOf(s));
    this.openSheet(
      room ? S.matchSettings : S.rulesTitle,
      room
        ? [
            ['main', S.tabSetup],
            ['now', S.rules],
          ]
        : [
            ...(['duel', 'ffa'] as const).map(m => [m, text(m)]),
            ...CHOICES.goal.map(g => [g, text(`rules_${g}`)]),
          ],
      room ? 'main' : now(),
      id => {
        const html = () => (id === 'main' ? main() : pages[id === 'now' ? now() : id]()),
          p = el(`<div class="opts">${html()}</div>`);
        this.paintField(p, s);
        p.addEventListener('change', e => {
          const i = e.target as HTMLInputElement;
          (s as unknown as Record<string, unknown>)[i.name] = valueOf(i);
          this.on.sound();
          if (!room) {
            this.on.save();
            this.sync();
            return;
          }
          room({ [i.name]: valueOf(i) });
          // A different mode has different choices. Keep the keyboard where it was.
          if (!['mode', 'goal', 'ffa', 'teams', 'team', 'field'].includes(i.name)) return;
          p.innerHTML = html();
          this.paintField(p, s);
          p.querySelector<HTMLElement>(`[name=${i.name}][value="${i.value}"]`)?.focus();
        });
        return p;
      },
    );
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

  private openSheet(title: string, tabs: string[][], first: string, build: (id: string) => HTMLElement) {
    this.opener = document.activeElement as HTMLElement | null;
    const wrap =
      el(`<div class="shade"><section class="sheet" role="dialog" aria-modal="true" aria-label="${title}">
      <header><h2>${title}</h2>
        <div class="tabs" role="tablist">${tabs.map(([id, t]) => `<button role="tab" type="button" data-tab="${id}" data-name="${t}">${t}</button>`).join('')}</div>
        <button class="btn quiet done" type="button">${S.done}</button></header>
      <div class="page" role="tabpanel"></div></section></div>`);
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
    list.find(b => b.dataset.tab === first)!.focus();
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
    const list: Action[] = ['forward', 'sprint', 'jump', 'crouch', 'fire', 'aim', 'wall', 'heal', 'dig', 'melt']; // prettier-ignore
    const more: Action[] = ['pistol', 'smg', 'shotgun', 'sniper', 'nextGun', 'emote', 'skip', 'talk'];
    return `<dl>${[...list, ...more]
      .map(
        a => `<div><dt>${a === 'forward' ? S.groupMove : S.actions[a]}</dt><dd>${this.on.pad(a)}</dd></div>`,
      )
      .join('')}</dl>`;
  }

  private page(id: string) {
    const s = this.saved;
    const slider = (k: keyof typeof RANGES, note: string, step = 0.05) => {
      const [lo, hi] = RANGES[k];
      return `<label class="slide"><span>${text(k)}<small>${note}</small></span><input type="range" name="${k}" min="${lo}" max="${hi}" step="${step}" value="${s[k]}"><output></output></label>`;
    };
    const check = (k: 'invert' | 'pistolWhenOut' | 'perf' | 'voice', note: string) =>
      `<label class="switch"><span>${text(k)}<small>${note}</small></span><input type="checkbox" role="switch" name="${k}" ${s[k] ? 'checked' : ''}></label>`;
    const pick = (k: 'quality' | 'cross' | 'crossColor', note: string, pre: string) =>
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
            : slider('fov', S.fovNote, 1) +
              (document.fullscreenEnabled
                ? `<div class="pick"><span>${S.fullscreen}<small>${S.fullscreenNote}</small></span><button class="btn quiet" type="button" id="full"></button></div>`
                : '') +
              slider('shake', S.shakeNote) +
              pick('quality', S.qualityNote, 'q') +
              check('perf', S.perfNote)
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
