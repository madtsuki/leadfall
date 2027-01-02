import { badgeIcon, fallIcon, flagIcon, flameIcon, gunIcon, headIcon } from './badges';
import type { Badge } from './sim/badges';
import type { Finish, FlagDid } from './sim/world';
import type { Action } from './binds';
import { isDeep } from './sim/arena';
import { LEAD, type WeaponId, WEAPONS, WEAPON_ORDER } from './sim/config';
import { type Alloy, ALLOY, ALLOYS, type Refusal } from './sim/alloys';
import { alloyIcon, buildIcons, canBuy, oreIcon, Shop } from './alloysUi';
import { emoteWheel } from './emotesUi';
import { EMOTES } from './sim/emotes';
import { Cues } from './cues';
import { clamp, damp } from './sim/math';
import { type Player, postName, type World } from './sim/world';

/** Who is who this match. Index is the player id; 0 is you. */
export interface Cast {
  name: string;
  color: string;
}
export interface Tag {
  id: number;
  x: number;
  y: number;
  scale: number;
  alpha: number; // less when it would be in the way
}
const BOARD = 6;
const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
import { fill, S } from './strings';

const $ = <T extends HTMLElement>(root: HTMLElement, q: string) => root.querySelector(q) as T;

const clock = (t: number) =>
  isFinite(t) ? `${Math.floor(Math.ceil(t) / 60)}:${String(Math.ceil(t) % 60).padStart(2, '0')}` : '';
/** Where on screen to mark a point, and what to say by it. */
export interface Spot {
  x: number;
  y: number;
  next: boolean;
  color: string;
  far: number; // metres
  t: number; // seconds until it moves or opens
  alpha?: number; // less when it would be in the way
  flag?: 'home' | 'out' | 'down'; // a flag, and how it is
  post?: PostMark;
}
/** A point in domination: whose it is, and who is taking it and how far along. No color is nobody. */
export interface PostMark {
  name: string;
  color: string;
  taker: string;
  k: number;
}
function setPost(b: HTMLElement, m: PostMark) {
  b.classList.toggle('free', !m.color);
  b.style.setProperty('--own', m.color || 'var(--paper)');
  b.style.setProperty('--taker', m.taker || 'transparent');
  b.style.setProperty('--k', m.k.toFixed(3));
}
const SPOTS = 5;

export class Hud {
  private el: Record<string, HTMLElement> = {};
  private slots: HTMLElement[];
  private shownLead = 0;
  private hpGhost = 100;
  private whose = 0;
  private markAge = 9;
  private markSize = 1;
  private markTilt = 0;
  private markKind = '';
  private total = 0;
  private dmgAge = 9;
  readonly cues: Cues;
  private vig = 0;
  private gainT = 0;
  private gained = 0;
  private bump = 0;
  private deny = 0;
  private keyName: (a: Action) => string = () => '';
  private cast: Cast[] = [];
  private bannerT = 0;
  private gap = 8;
  readonly shop = new Shop();
  private hadOre = 0;
  private oreGot = 0;
  private oreT = 0;
  private ready = false;
  private readyT = 0;
  private kit = -1;

  constructor(private root: HTMLElement) {
    const pips = (c: string) => `<div class="pips ${c}"></div>`;
    root.innerHTML = `
      <div class="scope"><i></i></div>
      <div class="vig"></div>
      <div class="cross"><i class="t"></i><i class="b"></i><i class="l"></i><i class="r"></i><i class="d"></i></div>
      <div class="blocked"></div>
      <div class="mark"><i></i><i></i><i></i><i></i></div><div class="ring"></div><div class="dmg"></div>
      <div class="cues" aria-hidden="true"></div>
      <div class="score"><span></span>${pips('you')}${pips('foe')}<span></span></div>
      <div class="sides"></div>
      <div class="tally"></div><div class="spots" aria-hidden="true">${`<div><b>${flagIcon}<em></em></b><span></span></div>`.repeat(SPOTS)}</div>
      <div class="posts" aria-hidden="true"></div>
      <ol class="board"></ol><div class="clock"></div>
      <div class="feed" aria-live="off"></div><div class="earned" role="status"></div><div class="tags"></div>
      <div class="grab">${S.clickToAim}</div>
      <div class="banner" role="status"><b></b><span></span></div>
      <div class="lack" role="status"><b></b><span></span><i></i></div>
      <div class="prompt"><b></b><span></span><i></i></div>
      <div class="watch" role="status" hidden><p><kbd></kbd><em>${S.watchBack}</em></p><div><span>${S.watching}</span><b></b></div><p><em>${S.watchNext}</em><kbd></kbd></p></div>
      <div class="corner"><div class="voices" aria-hidden="true"></div><div class="chat"></div></div>
      <div class="lesson" hidden><small></small><b></b><p></p><div><i></i></div><p class="pass"></p></div>
      <div class="vitals">
        <div class="orerow" aria-label="${S.ore}" hidden><kbd></kbd>${oreIcon}<b>0</b><span class="oregain"></span><div class="kit"></div></div>
        <div class="leadrow" aria-label="${S.lead}">
          <svg viewBox="0 0 38 26" aria-hidden="true"><path class="mold" d="M2 24 8.700 6h20.600L36 24z"/><g><path d="M1 25 8 5h22l7 20z" fill="#59616e"/><path d="M8 5h22l-3 6H11z" fill="#8b94a2"/></g></svg>
          <span class="leadnum">0</span><span class="gain"></span>
        </div>
        <div class="shield" aria-label="${S.shield}" hidden><i></i></div>
        <div class="hp" aria-label="${S.health}"><i class="ghost"></i><i class="fill"></i><b></b></div>
      </div>
      <div class="film"><p><b></b><span></span><span class="kit"></span></p><p class="buy" hidden><kbd></kbd><em>${S.alloysOut}</em></p><p class="skip"><kbd></kbd><em>${S.replaySkip}</em></p><div class="title" role="status"><small></small><strong></strong><span></span></div></div>
      <div class="slots">${WEAPON_ORDER.map(() => `<div class="slot"><b></b><span></span><em></em><i></i></div>`).join('')}</div>
      ${emoteWheel()}`;
    root.append(this.shop.root);
    $(root, '.film .skip').addEventListener('click', () => this.onSkip());
    for (const q of [
      'vig',
      'scope',
      'cross',
      'blocked',
      'mark',
      'ring',
      'dmg',
      'cues',
      'score',
      'sides',
      'board',
      'clock',
      'tally',
      'spots',
      'posts',
      'feed',
      'earned',
      'voices',
      'tags',
      'grab',
      'banner',
      'prompt',
      'orerow',
      'buy',
      'oregain',
      'shield',
      'watch',
      'lack',
      'leadrow',
      'emotes',
      'leadnum',
      'gain',
      'ghost',
      'fill',
    ])
      this.el[q] = $(root, '.' + q);
    this.cues = new Cues(this.el.cues);
    this.el.hpn = $(root, '.hp b');
    this.slots = [...root.querySelectorAll<HTMLElement>('.slot')];
    WEAPON_ORDER.forEach((w, i) => {
      $(this.slots[i], 'b').textContent = WEAPONS[w].name;
    });
  }

  /** Weapon slots and prompts always name the keys the player actually bound. */
  setKeys(name: (a: Action) => string) {
    this.keyName = name;
    WEAPON_ORDER.forEach((w, i) => ($(this.slots[i], 'em').textContent = name(w)));
    $(this.root, '.pass').textContent = fill(S.lessonSkip, { key: name('skip') });
    for (const q of ['.orerow kbd', '.film .buy kbd']) $(this.root, q).textContent = name('alloys');
  }

  reset() {
    this.cues.clear();
    this.vig = this.bannerT = this.gainT = this.lackT = 0;
    this.hpGhost = 100;
    this.markAge = this.dmgAge = 9;
    this.hadOre = this.oreGot = this.oreT = this.readyT = 0;
    this.ready = false;
    this.kit = -1;
    this.el.feed.replaceChildren();
    this.el.earned.replaceChildren();
  }

  /** The way out of a replay was clicked, which only works while the mouse is free. */
  onSkip = () => {};
  /** Said while you aim a wall. */
  plan = '';

  /** Lays out the scoreboard for a match. */
  setCast(w: World, cast: Cast[]) {
    const e = this.el,
      // Last one standing is a free-for-all too, scored by rounds.
      last = w.rules === 'rounds' && w.solo && cast.length > 2,
      ffa = w.rules === 'ffa' || last,
      teams = w.rules === 'rounds' && cast.length > 2 && !last,
      many = teams && w.teams > 2;
    this.cast = cast;
    e.orerow.hidden = !w.alloys;
    // Underground there is no sky behind the score.
    this.root.classList.toggle('deep', isDeep(w.arena));
    e.score.hidden = w.rules !== 'rounds' || many || last;
    for (const p of e.score.querySelectorAll('.pips')) p.innerHTML = '<i></i>'.repeat(w.winsNeeded);
    e.score.children[0].textContent = teams ? S.teamNames[0] : S.you;
    e.score.children[3].textContent = teams ? S.teamNames[1] : (cast[1]?.name ?? S.bot);
    e.sides.hidden = !teams;
    e.board.hidden = !ffa;
    e.clock.hidden = !w.comesBack && !last;
    // Teams that come back: each side's score and how near it is to winning.
    const tally = w.comesBack && !ffa;
    e.tally.hidden = !tally;
    e.clock.classList.toggle('low', tally);
    e.tally.innerHTML = tally
      ? w.points
          .map(
            (_, t) =>
              `<div class="${t ? '' : 'you'}" style="--c:${cast[w.players.find(p => p.team === t)!.id].color}"><span>${S.teamNames[t]}</span><b>0</b><i></i>${w.flags.length ? flagIcon : ''}</div>`,
          )
          .join('')
      : '';
    this.spots([]);
    e.posts.innerHTML = w.posts.map((_, i) => `<b class="post"><em>${postName(i)}</em></b>`).join('');
    e.posts.hidden = !w.posts.length;
    e.clock.classList.toggle('under', w.posts.length > 0);
    // Two teams sit under their scores. More than two carry their round wins in their own column.
    e.sides.classList.toggle('many', many);
    e.sides.innerHTML = Array.from({ length: teams ? w.teams : 0 }, (_, t) => {
      const list = cast.flatMap((c, i) => (w.teamOf(i) === t ? [c] : []));
      return `<div style="--c:${list[0].color}"><p>${list.map(() => '<i></i>').join('')}</p>${
        many ? `<div class="pips">${'<i></i>'.repeat(w.winsNeeded)}</div>` : ''
      }</div>`;
    }).join('');
    e.board.innerHTML = '<li><i></i><span></span><em class="kit"></em><b></b></li>'.repeat(
      Math.min(BOARD, cast.length),
    );
    e.tags.innerHTML = cast
      .map(
        c =>
          `<div style="--c:${c.color}"><span>${c.name}</span><em class="kit" data-b="0"></em><i></i></div>`,
      )
      .join('');
  }
  kill(by: number, of: number, how: Finish) {
    const d = document.createElement('div');
    d.className = by === 0 || of === 0 ? 'mine' : '';
    const names = (by === of ? [of] : [by, of]).map(i => {
      const b = document.createElement('b');
      b.textContent = this.cast[i].name;
      b.style.setProperty('--c', this.cast[i].color);
      return b;
    });
    const way = document.createElement('span');
    way.innerHTML = `${how.run > 1 ? `<em class="${how.run >= 5 ? 'hot' : ''}">${flameIcon}${how.run}</em>` : ''}${how.fall ? fallIcon : gunIcon(how.weapon)}${how.head ? headIcon : ''}`;
    d.append(...(by === of ? [way, names[0]] : [names[0], way, names[1]]));
    this.feedLine(d);
  }
  /** Who did what with whose flag. */
  flag(did: FlagDid, team: string, by: number) {
    const d = document.createElement('div');
    d.className = by === 0 ? 'mine' : '';
    const way = document.createElement('span');
    way.className = 'flagged';
    way.style.setProperty('--c', team);
    way.innerHTML = `${flagIcon}${S.flagFeed[did]}`;
    if (by >= 0) {
      const b = document.createElement('b');
      b.textContent = this.cast[by].name;
      b.style.setProperty('--c', this.cast[by].color);
      d.append(b);
    }
    d.append(way);
    this.feedLine(d);
  }
  /** Who took which point in domination. */
  took(i: number, team: string, by: number) {
    // Its letter jumps, so you see which one without reading the feed.
    if (!calm)
      this.el.posts.children[i]?.animate(
        [
          { scale: 1, offset: 0 },
          { scale: 1.5, offset: 0.2 },
          { scale: 1.5, offset: 0.5 },
          { scale: 1, offset: 1 },
        ],
        { duration: 800, easing: 'ease-out' },
      );
    const d = document.createElement('div'),
      who = document.createElement('b'),
      way = document.createElement('span');
    d.className = by === 0 ? 'mine' : '';
    who.textContent = this.cast[by].name;
    who.style.setProperty('--c', this.cast[by].color);
    way.className = 'flagged';
    way.style.setProperty('--c', team);
    way.textContent = fill(S.postFeed, { name: postName(i) });
    d.append(who, way);
    this.feedLine(d);
  }
  private feedLine(d: HTMLElement) {
    this.el.feed.prepend(d);
    while (this.el.feed.children.length > 4) this.el.feed.lastChild!.remove();
    setTimeout(() => d.remove(), 5000);
  }
  private earnedAt = 0;
  /** Shows what you just earned, one after another. */
  earned(list: Badge[]) {
    const now = performance.now();
    list.slice(0, 4).forEach(b => {
      const at = Math.max(now, this.earnedAt);
      this.earnedAt = at + 240;
      const d = document.createElement('div');
      d.innerHTML = `${badgeIcon(b)}<span>${S.badge[b]}</span>`;
      d.style.animationDelay = `${Math.round(at - now)}ms`;
      this.el.earned.append(d);
      while (this.el.earned.children.length > 4) this.el.earned.firstChild!.remove();
      setTimeout(() => d.remove(), at - now + 2600);
    });
  }
  /** An alloy of your own, among the badges. */
  tookAlloy(a: Alloy, tier: number) {
    const d = document.createElement('div');
    d.className = 'forged';
    d.innerHTML = `${alloyIcon(a)}<span>${fill(S.alloyGot, { name: S.alloys[a].name, n: 'I'.repeat(tier) })}</span>`;
    this.el.earned.append(d);
    while (this.el.earned.children.length > 4) this.el.earned.firstChild!.remove();
    setTimeout(() => d.remove(), 2600);
    if (this.shop.open) this.shop.took(a);
  }
  refuse(w: World, a: Alloy, no: Refusal) {
    if (this.shop.open) return this.shop.refuse(a, calm);
    const need = w.offer(0, a).cost,
      have = Math.floor(w.ore[0]);
    this.lack(S.alloys[a].name, fill(S.alloyNo[no], { have, need }), no === 'ore' ? have / need : 1);
  }
  /** The alloys panel, open or not. `mark` is the one a controller is on. */
  trade(w: World, open: boolean, mark: number) {
    this.shop.show(w, open, this.keyName('alloys'), mark);
    this.root.classList.toggle('trading', this.shop.open);
    const note = this.shop.root.querySelector('header em')!;
    if (note.getAttribute('data-pad') !== String(mark >= 0)) {
      note.setAttribute('data-pad', String(mark >= 0));
      note.lastChild!.textContent = mark >= 0 ? S.alloyPad : S.alloysClose;
    }
  }
  /** What you have to spend, what just came in, and what you wear. */
  private purse(w: World, dt: number) {
    const e = this.el,
      ore = Math.floor(w.ore[0]),
      more = ore - this.hadOre;
    if (more > 0 && !w.practice) {
      this.oreGot = this.oreT > 0 ? this.oreGot + more : more;
      this.oreT = 1.8;
    }
    this.hadOre = ore;
    this.oreT -= dt;
    const [, , n, gain, kit] = e.orerow.children as unknown as HTMLElement[],
      says = w.practice ? S.free : String(ore);
    if (n.textContent !== says) n.textContent = says;
    gain.textContent = `+${this.oreGot}`;
    gain.style.opacity = String(clamp(this.oreT * 2.5, 0, 1));
    if (w.builds[0] !== this.kit) {
      this.kit = w.builds[0];
      kit.innerHTML = buildIcons(this.kit);
    }
  }
  /** Shown while the browser hasn't handed over the mouse. */
  grab(on: boolean) {
    this.el.grab.classList.toggle('show', on);
  }
  /**
   * Names over the players worth naming: your side always, an enemy while you aim at them. In a replay, everyone in
   * view, and `people` is how they were then.
   */
  tags(w: World, list: Tag[], people = w.players) {
    const kids = this.el.tags.children as HTMLCollectionOf<HTMLElement>;
    for (let i = 0; i < kids.length; i++) {
      const t = list.find(q => q.id === i);
      kids[i].style.opacity = t ? t.alpha.toFixed(2) : '0';
      if (!t) continue;
      kids[i].style.transform =
        `translate(${t.x.toFixed(1)}px, ${t.y.toFixed(1)}px) translate(-50%, -100%) scale(${t.scale.toFixed(2)})`;
      (kids[i].children[2] as HTMLElement).style.transform = `scaleX(${people[i].hp / 100})`;
      const kit = kids[i].children[1] as HTMLElement,
        b = String(w.builds[i] ?? 0);
      if (kit.dataset.b === b) continue;
      kit.dataset.b = b;
      kit.innerHTML = buildIcons(+b);
    }
  }
  private standings(w: World) {
    const rounds = w.rules === 'rounds',
      won = rounds ? w.wins : w.kills;
    const order = w.kills
      .map((_, i) => i)
      .sort((a, b) => won[b] - won[a] || w.kills[b] - w.kills[a] || w.deaths[a] - w.deaths[b] || a - b);
    const top = order.slice(0, BOARD);
    if (!top.includes(0)) top[top.length - 1] = 0;
    const rows = this.el.board.children;
    top.forEach((id, k) => {
      const [dot, name, kit, n] = rows[k].children as unknown as HTMLElement[];
      const out = rounds && !w.players[id].alive,
        key = `${id}:${won[id]}:${out}:${w.builds[id]}`;
      if ((rows[k] as HTMLElement).dataset.k === key) return;
      (rows[k] as HTMLElement).dataset.k = key;
      rows[k].className = `${id ? '' : 'you'} ${out ? 'out' : ''}`;
      dot.style.background = this.cast[id].color;
      name.textContent = this.cast[id].name;
      kit.innerHTML = w.alloys ? buildIcons(w.builds[id], 2) : '';
      n.textContent = String(won[id]);
    });
    const line = rounds ? fill(S.standing, { n: w.players.filter(p => p.alive).length }) : clock(w.timeLeft);
    if (this.el.clock.textContent !== line) this.el.clock.textContent = line;
  }
  private tally(w: World) {
    [...this.el.tally.children].forEach((d, t) => {
      const n = String(Math.floor(w.points[t]));
      if (d.children[1].textContent !== n) d.children[1].textContent = n;
      (d.children[2] as HTMLElement).style.transform = `scaleX(${clamp(w.points[t] / w.target, 0, 1)})`;
      const f = w.flags[t],
        how = !f?.away ? '' : f.by < 0 ? 'down' : 'out';
      if (f && d.getAttribute('data-flag') !== how) d.setAttribute('data-flag', how);
    });
    const z = w.zone,
      lives = w.livesLeft[0];
    const says = z
      ? !z.open
        ? S.pointSoon
        : z.contested
          ? S.pointContested
          : z.team < 0
            ? S.pointFree
            : fill(S.pointHeld, { name: S.teamNames[z.team] })
      : w.posts.length
        ? this.postLine(w)
        : w.flags.length
          ? this.flagLine(w)
          : isFinite(lives)
            ? lives < 0
              ? S.livesOut
              : lives
                ? fill(S.livesLeft, { n: lives + 1 })
                : S.livesLast
            : '';
    const line = [clock(w.timeLeft), says].filter(Boolean).join('  \u00b7  ');
    if (this.el.clock.textContent !== line) this.el.clock.textContent = line;
  }
  /** The one thing about the flags that matters most to you now. */
  private flagLine(w: World) {
    const own = w.flags[0],
      mate = w.flags.find(f => f.by >= 0 && w.teamOf(f.by) === 0);
    if (w.carried(0) >= 0) return own.away ? S.flagWait : S.flagCarry;
    if (own.by >= 0) return fill(S.flagLost, { name: this.cast[own.by].name });
    if (own.away) return `${S.flagDown}, ${fill(S.seconds, { n: Math.ceil(own.t) })}`;
    return mate ? fill(S.flagMate, { name: this.cast[mate.by].name }) : S.flagGo;
  }
  /** The point you are standing on, or else how many are yours. */
  private postLine(w: World) {
    const me = w.players[0],
      i = me.alive ? w.posts.findIndex(q => w.within(me, q.at)) : -1,
      q = w.posts[i],
      name = postName(i);
    if (!q) return fill(S.postCount, { n: w.posts.filter(p => p.team === 0).length, of: w.posts.length });
    if (q.contested) return fill(S.postContested, { name });
    // What somebody else had begun has to be undone first.
    if (q.by > 0) return fill(S.postLosing, { name });
    return fill(q.team === 0 ? S.postYours : S.postTaking, { name });
  }
  /** The points in domination, all in a row under the score. */
  posts(list: PostMark[]) {
    list.forEach((m, i) => setPost(this.el.posts.children[i] as HTMLElement, m));
  }
  /** Marks for the point and the next one, for every point in domination, or for every flag. */
  spots(list: Spot[]) {
    [...(this.el.spots.children as HTMLCollectionOf<HTMLElement>)].forEach((d, i) => {
      const s = list[i];
      d.hidden = !s;
      if (!s) return;
      d.className = s.flag ? `flag ${s.flag}` : s.next ? 'next' : '';
      const mark = d.children[0] as HTMLElement;
      mark.className = s.post ? 'post' : '';
      if (s.post) {
        setPost(mark, s.post);
        if (mark.children[1].textContent !== s.post.name) mark.children[1].textContent = s.post.name;
      }
      d.style.setProperty('--c', s.color);
      d.style.opacity = (s.alpha ?? 1).toFixed(2);
      d.style.transform = `translate(${s.x.toFixed(1)}px, ${s.y.toFixed(1)}px) translate(-50%, -50%)`;
      const t =
        s.next || s.flag === 'down'
          ? fill(S.seconds, { n: Math.ceil(s.t) })
          : s.far > 0
            ? fill(S.metres, { n: Math.round(s.far) })
            : '';
      if (d.children[1].textContent !== t) d.children[1].textContent = t;
    });
  }
  hit(kind: '' | 'head' | 'kill', dmg: number) {
    // A body hit in the same tick as the kill must not downgrade the kill marker.
    if (this.markKind === 'kill' && this.markAge < 0.12 && kind !== 'kill') return;
    this.markKind = kind;
    this.markAge = 0;
    this.markSize = kind === 'kill' ? 1.45 : kind === 'head' ? 1.2 : 0.95 + Math.min(0.35, dmg / 200);
    this.markTilt = kind === 'kill' ? 0 : (Math.random() - 0.5) * 14;
    this.el.mark.className = `mark ${kind}`;
    this.gap += kind ? 9 : 5;
    if (dmg > 0) {
      this.total = this.dmgAge < 0.9 ? this.total + dmg : dmg;
      this.dmgAge = 0;
      this.el.dmg.classList.toggle('head', kind === 'head');
    }
  }
  hurt(dmg: number) {
    this.vig = Math.min(1, this.vig + dmg / 45);
  }
  gain(n: number) {
    this.gained = this.gainT > 0 ? this.gained + n : n;
    this.gainT = 1.3;
    this.bump = 1;
  }
  private lackT = 0;
  private lackShown = '';
  /** What couldn't be done and why, under the crosshair. `part` is how much of the lead for it there is. */
  lack(what: string, why: string, part = 1, on?: WeaponId | 'wall') {
    this.deny = 1;
    const d = this.el.lack,
      key = what + why,
      // Holding the trigger on an empty gun says so once, not four times a second.
      again = key === this.lackShown && this.lackT > 0.9;
    this.lackT = 1.5;
    if (again) return;
    this.lackShown = key;
    d.classList.toggle('nobar', part >= 1);
    d.children[0].textContent = what;
    d.children[1].textContent = why;
    (d.children[2] as HTMLElement).style.transform = `scaleX(${clamp(part, 0, 1)})`;
    const shake = (e: HTMLElement, by: number) =>
      e.animate(
        [0, -by, by, -by * 0.5, by * 0.3, 0].map(x => ({ translate: `${x}px 0` })),
        { duration: 260 },
      );
    shake(d, calm ? 0 : 7);
    const slot = on && on !== 'wall' ? this.slots[WEAPON_ORDER.indexOf(on)] : null;
    if (!slot) return;
    shake(slot, calm ? 0 : 5);
    slot.animate([{ boxShadow: 'inset 0 0 0 3px #c8260b' }, { boxShadow: 'inset 0 0 0 3px #c8260b00' }], {
      duration: 900,
      easing: 'ease-in',
    });
  }
  private picked = '';
  /** The emote wheel, while it is open. */
  emotes(open: { pick: number } | null) {
    const key = open ? String(open.pick) : '';
    if (key === this.picked) return;
    this.picked = key;
    const d = this.el.emotes;
    d.classList.toggle('show', !!open);
    this.root.classList.toggle('picking', !!open);
    // It fades out as it was.
    if (!open) return;
    [...d.querySelectorAll('svg > g')].forEach((g, i) => g.classList.toggle('on', i === open.pick));
    const [name, note] = d.querySelectorAll('p > *');
    name.textContent = open.pick < 0 ? S.emotePick : S.emotes[EMOTES[open.pick]];
    note.textContent = open.pick < 0 ? S.emoteNone : S.emoteGo;
  }
  banner(title: string, note: string, secs: number) {
    this.el.banner.children[0].textContent = title;
    this.el.banner.children[1].textContent = note;
    this.bannerT = secs;
  }

  /**
   * Bars across the top and bottom say this is a replay, and whose eyes it is through. Their health shows above the
   * caption, and their lead where it is known. `play` is for one that is shown for its own sake: it opens with a title.
   */
  film(by: Cast | null, key = '', lead = true, build = 0, play?: { title: string; note: string }) {
    this.root.classList.toggle('filming', !!by);
    this.root.classList.toggle('leadless', !!by && !lead);
    if (!by) return;
    const [b, note] = this.root.querySelectorAll<HTMLElement>('.film b, .film span');
    b.textContent = play?.title ?? S.replay;
    note.textContent = play ? by.name : fill(S.replayBy, { name: by.name });
    this.root.classList.toggle('playing', !!play);
    if (play) {
      const t = $(this.root, '.film .title');
      t.style.setProperty('--c', by.color);
      [play.title, by.name, play.note].forEach((s, i) => (t.children[i].textContent = s));
    }
    $(this.root, '.film .kit').innerHTML = buildIcons(build);
    const [cap, says] = this.root.querySelectorAll<HTMLElement>('.film .skip > *');
    cap.textContent = key;
    cap.hidden = says.hidden = !key;
    this.cues.clear();
  }

  private watching = '';
  /** Who you are watching while you are out, and the keys for the one before and the next when there are others. */
  watch(who: Cast | null, keys: string[] | null) {
    const now = who ? [who.name, who.color, ...(keys ?? [])].join('|') : '';
    if (now === this.watching) return;
    this.watching = now;
    const e = this.el.watch;
    e.hidden = !who;
    if (!who) return;
    e.style.setProperty('--c', who.color);
    $(e, 'b').textContent = who.name;
    e.querySelectorAll('p').forEach((p, i) => {
      p.hidden = !keys?.[i];
      $(p, 'kbd').textContent = keys?.[i] ?? '';
    });
  }

  private talkers = '';
  /** Who you hear speaking, and whether you are. */
  voices(you: boolean, ids: number[], news = '') {
    const key = `${you}|${ids}|${news}`;
    if (key === this.talkers) return;
    this.talkers = key;
    const row = (name: string, color: string, cls = '') => {
      const d = document.createElement('p'),
        b = document.createElement('b');
      d.className = cls;
      d.style.setProperty('--c', color);
      if (cls !== 'said')
        d.innerHTML =
          '<svg viewBox="0 0 16 16"><rect x="5.5" y="1" width="5" height="9" rx="2.5"/><path d="M3 7.5a5 5 0 0 0 10 0M8 12.5V15" fill="none"/></svg>';
      b.textContent = name;
      d.append(b);
      return d;
    };
    this.el.voices.replaceChildren(
      ...(news ? [row(news, '', 'said')] : []),
      ...ids.slice(0, 4).map(i => row(this.cast[i]?.name ?? '', this.cast[i]?.color ?? '')),
      ...(you ? [row(S.you, this.cast[0]?.color ?? '', 'you')] : []),
    );
  }

  /** How your crosshair looks. */
  cross(shape: string, color: string, size: number) {
    const c = this.el.cross;
    c.dataset.shape = shape;
    c.dataset.color = color;
    c.style.setProperty('--size', String(size));
  }
  /** The guided first run: what to do now, how far along it is. Safe markup only, `note` can hold key caps. */
  lesson(l: { count: string; title: string; note: string; part: number } | null) {
    const d = this.root.querySelector<HTMLElement>('.lesson')!;
    d.hidden = !l;
    if (!l) return;
    const [small, b, p, bar] = d.children as unknown as HTMLElement[];
    if (small.textContent !== l.count) {
      small.textContent = l.count;
      d.classList.remove('fresh');
      void d.offsetWidth;
      d.classList.add('fresh');
    }
    b.textContent = l.title;
    if (p.dataset.now !== l.note) {
      p.dataset.now = l.note;
      p.innerHTML = l.note;
    }
    (bar.firstChild as HTMLElement).style.transform = `scaleX(${l.part.toFixed(3)})`;
  }

  /** Changes only the line under the banner. */
  note(t: string) {
    if (this.el.banner.children[1].textContent !== t) this.el.banner.children[1].textContent = t;
  }

  update(
    w: World,
    viewYaw: number,
    blockedAt: { x: number; y: number } | null,
    focal: number,
    scoped: number,
    dt: number,
    /** Whose eyes a replay is through: the health and lead shown are theirs. */
    seen: Player | null = null,
  ) {
    const me = w.players[0],
      who = seen ?? me,
      e = this.el;
    // Going over to somebody else's, or back to yours, is not a loss to play out.
    if (who.id !== this.whose) {
      this.whose = who.id;
      this.shownLead = who.lead;
      this.hpGhost = Math.max(0, who.hp);
    }
    this.shownLead =
      Math.abs(who.lead - this.shownLead) < 0.6 ? who.lead : damp(this.shownLead, who.lead, 16, dt);
    e.leadnum.textContent = who.infiniteLead
      ? '∞'
      : String(who.lead < 1 ? 0 : Math.floor(this.shownLead + 1e-3));
    this.bump = Math.max(0, this.bump - dt * 6);
    this.deny = Math.max(0, this.deny - dt * 3);
    e.leadnum.style.transform = `translateX(${Math.sin(this.deny * 28) * this.deny * 7}px) scale(${1 + this.bump * 0.1})`;
    e.leadnum.style.color = this.deny > 0.05 ? '#c8260b' : '';
    this.lackT -= dt;
    e.lack.classList.toggle('show', this.lackT > 0 && me.alive);
    // The ingot melts away with the last hundred, down to an empty mold.
    e.leadrow.style.setProperty(
      '--full',
      who.infiniteLead ? '1' : clamp(this.shownLead / 100, 0, 1).toFixed(2),
    );
    e.leadrow.classList.toggle('out', who.lead < 1);
    this.gainT -= dt;
    e.gain.textContent = `+${Math.round(this.gained)}`;
    e.gain.style.opacity = me.infiniteLead || this.gained < 0.5 ? '0' : String(clamp(this.gainT * 2.5, 0, 1));

    const hp = Math.max(0, who.hp);
    this.hpGhost = this.hpGhost > hp ? damp(this.hpGhost, hp, 4, dt) : hp;
    e.fill.style.transform = `scaleX(${hp / 100})`;
    e.ghost.style.transform = `scaleX(${this.hpGhost / 100})`;
    e.hpn.textContent = String(Math.ceil(hp));
    const most = w.shieldOf(who);
    e.shield.hidden = !most;
    if (most) {
      e.shield.style.width = `${most}%`;
      (e.shield.firstChild as HTMLElement).style.transform = `scaleX(${clamp(who.shield / most, 0, 1)})`;
      if (who.shield > 0.5) e.hpn.textContent += ` + ${Math.ceil(who.shield)}`;
    }
    if (w.alloys) this.purse(w, dt);
    // In every match, so that nothing of an earlier one with alloys stays up in one without.
    const ready = canBuy(w);
    if (ready && !this.ready) this.readyT = 5;
    this.ready = ready;
    this.readyT -= dt;
    e.orerow.classList.toggle('ready', ready);
    e.buy.hidden = !ready || this.shop.open;

    WEAPON_ORDER.forEach((id, i) => {
      const s = this.slots[i],
        g = WEAPONS[id],
        own = me.owned.has(id),
        making = me.forge?.weapon === id;
      s.classList.toggle('on', making || (own && me.weapon === id && !me.forge));
      s.classList.toggle('no', !own && !making && me.lead < g.forge);
      const cost = w.shotCost(me, id),
        empty = own && me.lead < cost;
      s.classList.toggle('empty', empty);
      s.children[1].textContent = own
        ? empty
          ? S.emptyGun
          : cost
            ? fill(S.ammo, { n: cost })
            : S.free
        : fill(S.forge, { n: g.forge });
      (s.children[3] as HTMLElement).style.transform = `scaleX(${making ? me.forge!.t / LEAD.forgeTime : 0})`;
    });

    if (!e.board.hidden) this.standings(w);
    else if (w.comesBack) this.tally(w);
    if (!e.sides.hidden)
      [...e.sides.children].forEach((d, t) => {
        const size = this.cast.length / w.teams;
        [...d.children[0].children].forEach((c, n) =>
          c.classList.toggle('out', !w.players[t * size + n].alive),
        );
        [...(d.children[1]?.children ?? [])].forEach((c, n) => c.classList.toggle('on', n < w.wins[t]));
      });
    [...e.score.querySelectorAll('.pips')].forEach((p, i) =>
      [...p.children].forEach((c, n) => c.classList.toggle('on', n < w.wins[i])),
    );

    // The crosshair opens to the real spread cone, so what it shows is what you get.
    this.gap = damp(this.gap, Math.max(3, Math.tan(w.spreadOf(me)) * focal), 26, dt);
    e.cross.style.setProperty('--gap', `${this.gap.toFixed(1)}px`);
    const inScope =
      me.alive || this.root.classList.contains('filming') ? clamp((scoped - 0.7) / 0.25, 0, 1) : 0;
    e.scope.style.opacity = String(inScope);
    e.scope.parentElement!.classList.toggle('scoped', inScope > 0.5);
    e.cross.classList.toggle('empty', me.lead < w.shotCost(me));
    e.cross.style.opacity =
      !me.alive || inScope > 0
        ? '0'
        : me.sprinting || me.healing || me.forge || me.smelt || me.mantle || me.emote
          ? '0.25'
          : '1';
    e.blocked.style.opacity = blockedAt ? '1' : '0';
    if (blockedAt) {
      e.blocked.style.left = `${blockedAt.x}px`;
      e.blocked.style.top = `${blockedAt.y}px`;
    }

    // Snap in oversized, settle in 70 ms, hold, then get out of the way.
    const kill = this.markKind === 'kill',
      hold = kill ? 0.34 : 0.13;
    this.markAge += dt;
    const punch = Math.max(0, 1 - this.markAge / 0.07) ** 2;
    e.mark.style.opacity = String(clamp(1 - (this.markAge - hold) / 0.1, 0, 1));
    e.mark.style.transform = `rotate(${this.markTilt}deg) scale(${this.markSize * (1 + punch * 0.7)})`;
    const ring = kill ? clamp(this.markAge / 0.32, 0, 1) : 1;
    e.ring.style.opacity = String(1 - ring);
    e.ring.style.transform = `scale(${0.4 + 1.1 * (1 - (1 - ring) ** 3)})`;
    this.dmgAge += dt;
    e.dmg.textContent = String(Math.round(this.total));
    e.dmg.style.opacity = String(clamp((1 - this.dmgAge) / 0.25, 0, 1));
    e.dmg.style.transform = `scale(${1 + Math.max(0, 1 - this.dmgAge / 0.09) * 0.35})`;
    this.cues.update(viewYaw, me.pos, dt);
    this.vig = Math.max(0, this.vig - dt * 1.6);
    e.vig.style.opacity = String(
      Math.max(this.vig * 0.75, me.alive ? clamp((32 - me.hp) / 32, 0, 1) * 0.5 : 0),
    );

    this.bannerT -= dt;
    e.banner.style.opacity = String(clamp(this.bannerT * 4, 0, 1));

    const dig = me.alive && !me.forge && !me.smelt && !me.digging && w.phase !== 'countdown' && w.canDig(me);
    const heal = me.alive && !me.healing && !me.smelt && me.hp < 60 && me.lead >= 10,
      cover =
        me.alive && !me.healing && !me.smelt && most > 0 && me.hp >= 100 && me.shield < 1 && me.lead >= 20,
      spend = ready && !this.shop.open && w.phase !== 'over' && (w.instant(me) || this.readyT > 0);
    e.prompt.classList.toggle(
      'show',
      dig || heal || cover || spend || !!me.forge || me.smelt > 0 || !!this.plan,
    );
    (e.prompt.children[2] as HTMLElement).style.transform =
      `scaleX(${me.smelt ? clamp(me.smeltT / ALLOY.time, 0, 1) : 0})`;
    if (this.plan) this.prompt('', this.plan);
    else if (me.forge)
      this.prompt(this.keyName(me.forge.weapon), fill(S.forging, { weapon: WEAPONS[me.forge.weapon].name }));
    else if (me.smelt)
      this.prompt(this.keyName('alloys'), fill(S.alloyMaking, { name: S.alloys[ALLOYS[me.smelt - 1]].name }));
    else if (heal) this.prompt(this.keyName('heal'), S.healHint);
    else if (spend) this.prompt(this.keyName('alloys'), S.alloyReady);
    else if (dig) this.prompt(this.keyName('dig'), S.dig);
    else if (cover) this.prompt(this.keyName('heal'), S.shieldHint);
  }
  private prompt(key: string, text: string) {
    const [k, t] = this.el.prompt.children;
    if (k.textContent !== key) k.textContent = key;
    (k as HTMLElement).hidden = !key;
    if (t.textContent !== text) t.textContent = text;
  }
}
