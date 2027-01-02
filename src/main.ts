import { drawnBy, finished, playing, running as tellRunning, timing } from './telemetry';
import * as THREE from 'three';
import { Bot, dealStyles, SKILLS } from './ai/bot';
import { Sound } from './audio';
import { Chat } from './chat';
import { clearance, type Patch, patch, tagScale } from './clear';
import { type Cast, Hud, type Tag, type PostMark, type Spot } from './hud';
import { Controls } from './input';
import { Rig } from './render/camera';
import { Onlooker, toWatch, watchable } from './render/onlooker';
import { Effects } from './render/effects';
import { COLOR, dark, paint, paintPeople, RIVALS } from './render/palette';
import { Stage } from './render/scene';
import { Stickman } from './render/stickman';
import { navFor } from './ai/nav';
import { type Action, nameFor, readLayout } from './binds';
import { Menus, type Report } from './menu';
import { Voice } from './voice';
import { cardOf, Perf } from './perf';
import { EXTRAS, load, type MatchMode, PERF_VIEWS } from './settings';
import { tier } from './render/surface';
import { type Arena, type Box, FOUNDRY, isDeep, raycast } from './sim/arena';
import { DT, HEAT, HZ, NIGHT, ROUND, type WeaponId, WEAPONS, ZONE } from './sim/config';
import { addMatch, loadCareer, newStats } from './sim/stats';
import { MAPS } from './sim/maps';
import { PLAY } from './sim/plays';
import { Pace, type Recap } from './sim/recap';
import { generateSteps } from './sim/mapgen';
import { add, clamp, dirFrom, dist, lerp, norm, sub, type V3, v3 } from './sim/math';
import { ALLOY } from './sim/alloys';
import { worn } from './hats';
import { hatPictures } from './render/hats';
import type { Client } from './net/client';
import { type About, type Clip, develop, Reel } from './net/reel';
import { Online } from './net/online';
import { cleanCode, type MatchOptions, matchOptions, mapOf, matchRules, type Seated } from './net/protocol';
import { gameOf, lobbyKey } from './games';
import { Lesson, STEPS } from './lesson';
import { padMenu, padName } from './pad';
import { sayPlay } from './playsUi';
import { reportCrashes } from './report';
import { type Film, Tape } from './replay';
import { cycle, ranDry } from './swap';
import {
  emptyInput,
  type Ev,
  eyeOf,
  headOf,
  type Player,
  type Post,
  type Zone,
  postName,
  rayPlayer,
  World,
} from './sim/world';
import { fill, S } from './strings';

type Mode = 'menu' | 'range' | MatchMode;

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const overlay = document.querySelector<HTMLElement>('#overlay')!;

const nightfall = matchMedia('(prefers-color-scheme: dark)');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = (() => {
  try {
    return localStorage;
  } catch {
    return null; // private mode
  }
})();
const read = (key: string) => store?.getItem(key) ?? null;
const saved = load(read('leadfall'), calm);

const sound = new Sound();
const voice = new Voice(sound);
const menus = new Menus(overlay, saved, {
  save: () => save(),
  preview: o => preview(o),
  play: () => void play(),
  range: () => begin('range', FOUNDRY),
  learn: () => learn(),
  full: () => void full(),
  pad: a => {
    const g = navigator.getGamepads?.().find(q => q?.connected && q.mapping === 'standard');
    return g ? padName(a, g.id) : null;
  },
  resume: () => resume(),
  leave: () => goHome(),
  online: () => menus.online(),
  quick: () => go(() => online.say({ t: 'quick', games: saved.quick, twists: saved.twists })),
  create: () =>
    go(() =>
      online.say({ t: 'create', options: matchOptions(saved), games: saved.quick, twists: saved.twists }),
    ),
  join: code => go(() => online.say({ t: 'join', code })),
  room: {
    options: o => {
      Object.assign(saved, o);
      save();
      online.say({ t: 'options', options: o });
    },
    team: team => online.say({ t: 'team', team }),
    aim: o => {
      if (o.games?.length) saved.quick = o.games;
      if (o.twists) saved.twists = o.twists;
      if (o.games?.length || o.twists) save();
      online.say({ t: 'aim', ...o });
    },
    find: (games, twists) => online.say({ t: 'quick', games, twists }),
    follow: () => online.say({ t: 'follow' }),
    back: () => {
      if (!online.say({ t: 'back' })) goHome();
    },
    begin: () => online.say({ t: 'begin' }),
    leave: () => leaveRoom(),
  },
  party: () => {
    const r = online.room;
    return r?.open && r.party ? (r.lead ? 'lead' : 'mate') : null;
  },
  voice: {
    state: () => voice.mic,
    people: () =>
      net
        ? people.flatMap((id, i) =>
            i && id >= 0 ? [{ id, name: cast[i].name, color: cast[i].color, muted: muted.has(id) }] : [],
          )
        : (menus.roomPeople()?.map(p => ({ ...p, muted: muted.has(p.id) })) ?? null),
    mute: (id, on) => {
      if (on) muted.add(id);
      else muted.delete(id);
      if (on) voice.hush(id);
      chat();
    },
  },
  career: () => loadCareer(read('leadfall-stats')),
  state: () => gameState(),
  watch: id => watchPlay(id),
  hats: (list, size) => hatPictures(renderer, list, saved.hatColor, size, saved.hatWay),
  dress: () => dress(),
  sound: () => {
    sound.start();
    sound.click();
  },
});

/** No graphics card in use: the processor is drawing every pixel. */
let software = false;
const renderer = (() => {
  try {
    // Edge smoothing can only be chosen up front, so ask a throwaway context what we are drawing with.
    const probe = document
      .createElement('canvas')
      .getContext('webgl2', { powerPreference: 'high-performance' });
    if (probe) {
      software = cardOf(probe).software;
      probe.getExtension('WEBGL_lose_context')?.loseContext();
    }
    return new THREE.WebGLRenderer({ canvas, antialias: !software, powerPreference: 'high-performance' });
  } catch (e) {
    menus.fatal(S.noGraphicsTitle, S.noGraphics);
    throw e;
  }
})();
canvas.addEventListener('webglcontextlost', () => {
  pause();
  menus.fatal(S.lostTitle, S.lost);
});
renderer.toneMapping = THREE.NoToneMapping;
renderer.info.autoReset = false; // one frame is several passes
menus.software = software;
tier.lite = software || saved.quality === 'fast';

const stage = new Stage(),
  fx = new Effects(),
  rig = new Rig(),
  onlooker = new Onlooker(),
  hud = new Hud(document.querySelector('#hud')!),
  controls = new Controls(canvas),
  perf = new Perf(document.body, renderer);
drawnBy(perf.card, perf.software);
stage.scene.add(fx.group);
let men: Stickman[] = [];

// How you died, from the other side: a second set of bodies acts out the last few seconds while yours wait.
const tape = new Tape();
let ghosts: Stickman[] = [];
let film: Film | null = null;
/** When each point last changed hands, for the flash on its floor. */
const claims = new Map<number, number>();
let fell: { by: number; at: number } | null = null; // a death not yet replayed

/** Offline, what the server does online: finds the best moments while the match is played. */
let reel: Reel | null = null;
let pace: Pace | null = null;
/** What the match said about everyone, once it is over. */
let recap: Recap[] | null = null;
/** Who had a best moment, once the match is over, and those watched so far. By the server's numbers, as in the clips. */
let plays: { all: About[]; clips: Map<number, Clip>; best: number; from: Reel | null } | null = null;
/** The film on now is one of those, not how you died. */
let show = false;
/** The results, held back for the play of the game until this time at the latest. */
let held: { report: () => Report; until: number } | null = null,
  concluded: (() => Report) | null = null;
/** The best moment asked for, which has yet to arrive, and when to stop waiting for it. */
let wanted: { seat: number; until: number } | null = null;

let cast: Cast[] = [];

const save = () => {
  controls.sensitivity = saved.sensitivity;
  controls.aimSensitivity = saved.aimSensitivity;
  controls.invert = saved.invert;
  controls.padSpeed = saved.padLook;
  controls.dumpShare = saved.dumpShare;
  rig.shakeScale = saved.shake;
  rig.view = saved.fov;
  hud.cross(saved.cross, saved.crossColor, saved.crossSize);
  sound.setVolume(saved.volume);
  sound.setVoices(saved.voiceVolume);
  chat();
  controls.toggles = saved.toggles;
  controls.bind(saved.binds);
  hud.setKeys(keyOf);
  perf.show(saved.perf);
  setQuality();
  setTheme();
  try {
    store?.setItem('leadfall', JSON.stringify(saved));
  } catch {
    /* full or blocked: settings last for this visit */
  }
};

/** What to press for something, on whatever is being played with. */
const keyOf = (a: Action) => (controls.pad ? padName(a, controls.padId) : nameFor(saved.binds, a));
controls.onSwitch = () => {
  hud.setKeys(keyOf);
  document.body.classList.toggle('pad', controls.pad);
};
controls.onPad = (code, down) => {
  if (controls.active) {
    if (code === 'Pad9' && down) pause();
    else if (code === 'Pad3' && down) skipFilm();
    else voiceKey(code, down);
    return;
  }
  if (down && show && (code === 'Pad3' || code === 'Pad1')) return skipFilm();
  // Free in menus, and released there too if it was held when one came up.
  if (controls.actionOf(code) === 'talk') return voiceKey(code, down);
  if (!down) return;
  menus.stir();
  sound.start();
  if (code === 'Pad9' && paused && !ended) return resume();
  padMenu(overlay, code);
};
// Plugging one in can make a tablet playable.
for (const t of ['gamepadconnected', 'gamepaddisconnected'] as const)
  addEventListener(t, () => mode === 'menu' && !online.room && menus.again());

/** Fullscreen, with Esc kept for the menu where the browser allows it. */
async function full() {
  const keys = (navigator as { keyboard?: { lock?: (k: string[]) => Promise<void>; unlock?: () => void } })
    .keyboard;
  try {
    if (document.fullscreenElement) return await document.exitFullscreen();
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    await keys?.lock?.(['Escape']);
  } catch {
    /* refused: nothing changes */
  }
}

/** The guided first run, on the practice range. */
let lesson: Lesson | null = null;
function learn() {
  saved.taught = true;
  save();
  begin('range', FOUNDRY);
  lesson = new Lesson(world);
  hud.banner('', '', 0);
  tellLesson();
}
function tellLesson() {
  const s = lesson?.step;
  if (!s) return hud.lesson(null);
  const [title, note] = S.lesson[s],
    cap = (t: string) => {
      const k = document.createElement('kbd');
      k.textContent = t;
      return k.outerHTML;
    },
    words = s === 'move' && controls.pad ? S.lessonPad : note;
  hud.lesson({
    count: fill(S.lessonCount, { n: lesson!.number, of: STEPS.length }),
    title,
    note: words.replace(/\{(\w+)\}/g, (_, a: Action) => cap(keyOf(a) || S.aKey)),
    part: lesson!.part,
  });
}
function endLesson() {
  lesson = null;
  hud.lesson(null);
  sound.sting(true, true);
  paused = true;
  controls.active = false;
  controls.release();
  if (document.pointerLockElement) document.exitPointerLock();
  menus.taught(
    () => {
      saved.skill = 'easy';
      saved.mode = 'duel';
      save();
      void play();
    },
    () => resume(),
  );
}
function skipStep() {
  if (!lesson || paused) return;
  lesson.next();
  if (!lesson.step) endLesson();
}

let mode: Mode = 'menu';
reportCrashes(() => mode);
let world = new World(1);
let bots: (Bot | null)[] = [];
let paused = false,
  ended = false,
  acc = 0,
  lastTick = 4,
  stepSide = false;
let aim: V3 = { x: 0, y: 1, z: 0 };
let shown: THREE.Vector3[] = [];
let deadFor = 0;

const css = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
const colorOf = (id: number) =>
  world.teamOf(id) === world.teamOf(0)
    ? COLOR.you
    : world.solo
      ? RIVALS[(id - 1) % RIVALS.length]
      : [COLOR.you, COLOR.foe, COLOR.red, COLOR.green][world.teamOf(id)];

const breathe = () => new Promise(r => setTimeout(r));
/** Builds a map a candidate at a time, so the page keeps drawing. Null if it was called off. */
async function build(o: MatchOptions, step: (done: number) => void, wanted = () => true) {
  const { players, teams } = matchRules(o),
    job = generateSteps((Math.random() * 1e9) | 0, { players, teams: o.mode === 'ffa' ? 0 : teams });
  for (let s = job.next(); ; s = job.next()) {
    if (!wanted()) return null;
    if (s.done) {
      navFor(s.value);
      return s.value;
    }
    step(s.value);
    await breathe();
  }
}

async function play() {
  const next = saved.mode,
    { players } = matchRules(saved);
  clearTimeout(soon);
  asked++;
  try {
    const made = mapOf(saved);
    // The new map behind the menu is the one you get.
    const seen = !made && fresh?.key === lobbyKey(saved) && !fresh.played ? fresh : null;
    menus.building(made || seen ? 1 : 0);
    await breathe();
    if (made) {
      if (!isDeep(MAPS[made])) navFor(MAPS[made]);
      return begin(next, MAPS[made], players);
    }
    if (!seen) {
      const t = timing('build map', { players, mode: next }),
        arena = await build(saved, k => menus.building(k * 0.85)).finally(t.done);
      fresh = { key: lobbyKey(saved), arena: arena!, played: false };
      menus.building(1);
      await breathe();
    }
    fresh!.played = true;
    begin(next, fresh!.arena, players);
  } catch (e) {
    console.error(e);
    menus.buildFailed();
  }
}

// ------------------------------------------------------------------ the match behind the menu

/** The last map built on the spot, and the kind of lobby it is for. */
let fresh: { key: string; arena: Arena; played: boolean } | null = null;
/** What the match behind the menu is a match of, and whether that is what was asked for or only stands in for it. */
let staged = matchOptions(saved),
  settled = false;
/** Everything about a match that can be seen from outside. Changing how many kills win doesn't restart it. */
const sight = (o: MatchOptions) => [gameOf(o), mapOf(o), lobbyKey(o), o.skill, o.alloys].join();
let soon = 0,
  asked = 0; // goes up with every change of mind, so a map built for an earlier one is dropped

/** Shows this kind of match behind the menu. Flicking through the choices only builds the one you stop at. */
function preview(o: MatchOptions) {
  clearTimeout(soon);
  const mine = ++asked,
    next = matchOptions(o);
  if (mode !== 'menu' || (settled && sight(next) === sight(staged))) return;
  soon = window.setTimeout(() => void restage(next, mine), 140);
}
async function restage(o: MatchOptions, mine: number) {
  try {
    let arena = mapOf(o) ? MAPS[mapOf(o)!] : fresh?.key === lobbyKey(o) && !fresh.played ? fresh.arena : null;
    if (!arena) {
      arena = await build(
        o,
        () => {},
        () => mine === asked && mode === 'menu',
      );
      if (!arena) return;
      fresh = { key: lobbyKey(o), arena, played: false };
    }
    if (mine !== asked || mode !== 'menu') return;
    demo(o, arena);
    settled = true;
    if (!calm) canvas.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
  } catch (e) {
    // The match already on carries on. Play says so if the map really can't be built.
    console.error(e);
  }
}
/** Bots play it, you included. */
function demo(o: MatchOptions, arena: Arena) {
  const seed = (Math.random() * 1e9) | 0,
    { rules, players } = matchRules(o),
    styles = dealStyles(players, seed);
  staged = o;
  const w = new World(seed, { ...rules, arena });
  // Nobody is here to get ready.
  if (w.phase === 'countdown') w.phaseT = Math.min(w.phaseT, 0.8);
  bots = [];
  for (let i = 0; i < players; i++) bots.push(new Bot(i, SKILLS[o.skill], seed + i + 1, bots, styles[i]));
  enter(
    'menu',
    w,
    w.players.map(() => ({ id: -1, name: null, look: null })),
  );
}
/** Back to the menu. Something has to be on at once, so a map still to be built is stood in for. */
function toMenu(o: MatchOptions = saved) {
  net = null;
  chat();
  asked++;
  clearTimeout(soon);
  const now = matchOptions(o),
    made = mapOf(now);
  if (made) demo(now, MAPS[made]);
  else if (fresh?.key === lobbyKey(now)) demo(now, fresh.arena);
  else {
    const small = { ...now, map: 'foundry', field: 'made', team: 3 } as const;
    demo(small, MAPS[mapOf(small)!]);
  }
  settled = !!made || (fresh?.key === lobbyKey(now) && !fresh.played);
  menus.home();
  layout();
}

/** Online the server keeps count: what is predicted here is only for show. */
const statsNow = () => (net ? (net.told ?? world.players.map(newStats)) : world.stats);

/** Adds this match to your totals, once. Read fresh each time, so two open tabs don't undo each other. */
let banked = true;
function bank(won?: boolean) {
  if (banked) return;
  banked = true;
  const c = loadCareer(read('leadfall-stats'));
  addMatch(c, statsNow()[0], won);
  try {
    store?.setItem('leadfall-stats', JSON.stringify(c));
  } catch {
    /* storage is full: the match itself still shows */
  }
}
addEventListener('pagehide', () => bank());

function begin(next: 'range' | MatchMode, arena: Arena = FOUNDRY, players = 2) {
  asked++;
  net = null;
  chat();
  const seed = (Math.random() * 1e9) | 0;
  const w = new World(
    seed,
    next === 'range'
      ? { rules: 'practice', players, arena, alloys: saved.alloys === 'on' }
      : { ...matchRules({ ...saved, mode: next }).rules, arena },
  );
  bots = [];
  const styles = dealStyles(players, seed);
  for (let i = 0; i < players; i++)
    bots.push(next === 'range' || !i ? null : new Bot(i, SKILLS[saved.skill], seed + i + 1, bots, styles[i]));
  enter(
    next,
    w,
    w.players.map((_, i) => ({ id: -1, name: i && players > 2 ? S.names[i - 1] : null, look: null })),
  );
}

/** Puts a world on the screen: bodies, names, sounds and menus. */
function enter(next: Mode, w: World, seats: Seated[]) {
  bank();
  lesson = null;
  hud.lesson(null);
  banked = next === 'menu' || next === 'range';
  mode = next;
  world = w;
  claims.clear();
  ranFor = 0;
  playing({ mode: next, map: placeName(), online: !!net });
  stage.setArena(world.arena);
  for (const m of men) m.dispose();
  men = world.players.map((_, i) => {
    const m = new Stickman(colorOf(i), world.teamOf(i) !== world.teamOf(0));
    m.onStep = (pos, speed) => footstep(i, pos, speed);
    stage.scene.add(m.group);
    return m;
  });
  shown = world.players.map(() => new THREE.Vector3());
  drip = world.players.map(() => 0);
  for (const m of ghosts) m.dispose();
  ghosts =
    next === 'menu' || next === 'range'
      ? []
      : world.players.map((_, i) => {
          const m = new Stickman(colorOf(i), world.teamOf(i) !== world.teamOf(0));
          stage.scene.add(m.group);
          return m;
        });
  film = null;
  show = false;
  held = plays = wanted = concluded = recap = null;
  pace = ghosts.length && !net ? new Pace(world) : null;
  reel = ghosts.length && !net ? new Reel(world) : null;
  hud.film(null);
  mySight = new Sight();
  told = false;
  mySight.plain = world.players.map((_, i) => (i ? 0 : 1));
  seated(seats);
  paused = ended = false;
  sound.matchOver(false);
  acc = deadFor = 0;
  freshRound();
  hud.reset();
  typing.clear();
  hud.setCast(world, cast);
  // Ready every material now, not the first time each one is seen mid-fight.
  renderer.compile(stage.scene, rig.camera);
  document.body.classList.toggle('in-menu', next === 'menu');
  if (next === 'menu') {
    controls.active = false;
    onlooker.reset();
  } else {
    menus.close();
    capture();
  }
  // Dropped into a match that is on, or back in it: which round it is isn't known yet, so it says what is played.
  const late = !!net && net.start.tick > ROUND.countdown * HZ;
  if (world.rules === 'rounds' && next !== 'menu')
    late
      ? hud.banner(text(`game_${next === 'teams' ? 'rounds' : next}`), withRules(aimOf()), 2.6)
      : hud.banner(fill(S.round, { n: 1 }), roundNote(), 2.6);
  if (world.comesBack) hud.banner(text(`game_${world.rules}`), withRules(aimOf()), 2.6);
  if (next === 'range') hud.banner(S.range, S.rangeNote, 2.2);
  layout();
}

/** On a floor that breaks, the first round says so. */
/** Names what is special about this match as it starts, since in public nobody here chose it. */
const withRules = (note: string) =>
  [...EXTRAS.filter(e => world[e]).map(e => S[`opt_${e}`]), note].filter(Boolean).join('. ');
const roundNote = () =>
  world.round > 1 ? S.forgeNow : withRules(isDeep(world.arena) ? S.floorNote : S.forgeNow);

/** Names and hats. Online they change as people come and go. */
function seated(seats: Seated[]) {
  looks = seats.map(s => s.look);
  cast = world.players.map((_, i) => ({
    name: i === 0 ? S.you : (seats[i].name ?? (world.players.length === 2 ? S.bot : S.names[i - 1])),
    color: css(colorOf(i)),
  }));
  dress();
}
/** Dims the page and the picture together, or brings them back. */
function setTheme() {
  const night = saved.theme === 'dark' || (saved.theme === 'auto' && nightfall.matches),
    page = night || evening,
    root = document.documentElement.classList;
  if (night === dark && page === root.contains('dark')) return;
  if (night !== dark) {
    paint(night);
    document.querySelector('meta[name=theme-color]')!.setAttribute('content', css(COLOR.sky));
    stage.repaint();
  }
  paintPeople(page);
  root.toggle('dark', page);
  for (const list of [men, ghosts]) list.forEach((m, i) => m.paint(colorOf(i)));
  if (!cast.length) return;
  cast = cast.map((c, i) => ({ ...c, color: css(colorOf(i)) }));
  typing.paint(cast.map(c => c.color));
  hud.setCast(world, cast);
  menus.voiceNews();
  if (paused && !ended) menus.refresh(menuReport());
}
nightfall.addEventListener('change', setTheme);
/** It has got dark in the match, so the interface and everyone in it turn light on dark, whatever the theme. */
let evening = false;
function setEvening(on: boolean) {
  if (on === evening) return;
  evening = on;
  setTheme();
}
let looks: Seated['look'][] = [];
/** Everyone's hat, on them and on their double in replays. */
function dress() {
  const now = new Date();
  men.forEach((m, i) => {
    const l = i ? looks[i] : saved;
    for (const q of [m, ghosts[i]])
      q?.wear(worn(l?.hat ?? 'none', now), l?.hatColor ?? 'red', l?.hatWay ?? 'front');
  });
}

function freshRound() {
  tape.clear();
  fell = null;
  hud.cues.clear();
  fx.clear();
  rig.snap();
  men.forEach(m => m.reset());
  controls.yaw = world.players[0].yaw;
  controls.pitch = 0;
  lastTick = 4;
}

// ------------------------------------------------------------------ events: every one is seen and heard

/** Sparks off a shield. */
const STEEL = 0xaab2bd;
/** How each gun looks when fired: body recoil, muzzle flash, tracer width, camera shake. */
const SHOT_LOOK = {
  pistol: { kick: 13, flash: 0.19, tracer: 0.022, shake: 0.07 },
  smg: { kick: 8, flash: 0.17, tracer: 0.022, shake: 0.07 },
  shotgun: { kick: 26, flash: 0.34, tracer: 0.016, shake: 0.34 },
  sniper: { kick: 30, flash: 0.36, tracer: 0.045, shake: 0.4 },
};
const vec = (p: V3) => new THREE.Vector3(p.x, p.y, p.z);

/** You tried something there isn't the lead for. Said where you are looking, in the count, and in sound. */
function lacking(what: string, need: number, on?: WeaponId | 'wall') {
  const have = world.players[0].lead;
  sound.short(have / need);
  hud.lack(what, fill(S.lackOf, { have: Math.floor(have), need }), have / need, on);
}

/** How many shots from the end the ticking starts. */
const LOW: Partial<Record<WeaponId, number>> = { smg: 8, shotgun: 2, sniper: 1 };
/** Warns on the way down: the last few shots, and the moment nothing is left for the gun in hand. */
function running(before: number, events: Ev[], heal: boolean) {
  const me = world.players[0];
  if (me.infiniteLead || !me.alive) return;
  const cost = world.shotCost(me),
    left = cost ? Math.floor(me.lead / cost) : Infinity,
    low = LOW[me.weapon] ?? 0;
  if (ranDry(me, before, false)) {
    sound.spent();
    hud.lack(
      fill(S.lackEmpty, { gun: WEAPONS[me.weapon].name }),
      saved.pistolWhenOut ? S.lackSwap : S.lackShot,
      me.lead / cost,
      me.weapon,
    );
  } else if (left <= low && events.some(e => e.t === 'shot' && !e.p)) sound.low((left - 1) / low);
  // Asking to heal with nothing, or running out partway.
  if (heal && me.hp < 100 && me.lead < 1 && (!healed || before >= 1)) {
    if (before >= 1) sound.spent();
    else sound.short(0);
    hud.lack(S.actions.heal, S.lackNone, 0);
  }
  healed = heal;
}
let healed = false;

/** Draws a blow, and the smack where it lands if it does. */
function blowFrom(p: Player, man: Stickman, all: Player[], hit: boolean, watched: boolean) {
  const way = man.swing(hit);
  if (watched) {
    rig.shake(hit ? 0.3 : 0.08);
    rig.tip(way * (hit ? 0.03 : 0.016));
  }
  if (!hit) return;
  const gap = (q: Player) => Math.hypot(q.pos.x - p.pos.x, q.pos.y - p.pos.y, q.pos.z - p.pos.z),
    [foe] = all.filter(q => q.id !== p.id && q.team !== p.team).sort((a, b) => gap(a) - gap(b));
  if (!foe) return;
  const dx = foe.pos.x - p.pos.x,
    dz = foe.pos.z - p.pos.z,
    d = Math.hypot(dx, dz) || 1,
    near = Math.max(0, d - 0.16) / d;
  fx.smack(
    {
      x: p.pos.x + dx * near,
      y: clamp(p.pos.y + p.height * 0.7, foe.pos.y + 0.4, foe.pos.y + foe.height - 0.3),
      z: p.pos.z + dz * near,
    },
    { x: dx / d, y: 0.1, z: dz / d },
    rig.camera,
  );
}

/** Drops a body where it was hit. One that was out of sight is put where it really is first. */
function fall(e: Extract<Ev, { t: 'death' }>) {
  const p = world.players[e.p],
    man = men[e.p];
  // Not known yet: it is laid down once it is.
  if (p.hidden) return;
  if (vanished[e.p]) {
    man.reset();
    man.update(p, vec(p.pos), DT);
    vanished[e.p] = false;
  }
  man.die(vec(e.pos), vec(e.dir), e.force, DT);
}

function present(e: Ev) {
  const quiet = mode === 'menu';
  const near = (id: number): V3 | null => (id === 0 && !quiet ? null : world.players[id].pos);
  if ('p' in e && e.t !== 'death') {
    // Heard but not seen: no dust, sparks or beads in the fog.
    const clearly = shows(e.p);
    // Out of sight, nobody was told where they are.
    if (world.players[e.p].hidden && e.t !== 'wall' && e.t !== 'spawn' && e.t !== 'shot') return;
    const id = e.p,
      man = men[id],
      p = world.players[id],
      at = near(id),
      mine = id === 0 && !quiet;
    switch (e.t) {
      case 'shot': {
        const w = WEAPONS[e.weapon],
          look = SHOT_LOOK[e.weapon];
        man.shot(look.kick);
        fx.muzzle(man.muzzle, man.gunDir, look.flash, rig.camera);
        for (const end of e.ends) fx.tracer(man.muzzle, end, look.tracer);
        if (mine) {
          rig.kick(w.kick * 0.75);
          controls.pitch = clamp(controls.pitch + w.kick * 0.28, -1.35, 1.35);
          controls.yaw += (Math.random() - 0.5) * w.kick * 0.35;
          rig.shake(look.shake * (1 - rig.scoped * 0.6));
        }
        if (!quiet) sound.shot(e.weapon, at);
        const me = world.players[0];
        if (!quiet && me.alive && p.team !== me.team) hud.cues.shot(id, p.pos, me.pos, e.ends);
        break;
      }
      case 'swing':
        blowFrom(p, man, world.players, e.hit, mine);
        if (!quiet) {
          sound.swing(at);
          if (e.hit) sound.blow(at);
        }
        break;
      case 'spawn':
        man.reset();
        if (mine) {
          hud.cues.clear();
          rig.snap();
          controls.yaw = p.yaw;
          controls.pitch = 0;
          hud.banner('', '', 0);
        }
        break;
      case 'dry':
        if (mine) {
          sound.dry();
          lacking(WEAPONS[p.weapon].name, e.need, p.weapon);
        }
        break;
      case 'denied':
        if (mine) {
          if (e.need) lacking(e.what === 'wall' ? S.actions.wall : WEAPONS[e.what].name, e.need, e.what);
          else {
            sound.denied();
            hud.lack(S.actions.wall, S.wallNoRoom);
          }
        }
        break;
      case 'jump':
        man.jump();
        if (clearly) fx.landing(p.pos, 0);
        if (!quiet) sound.jump(at);
        break;
      case 'land': {
        const k = clamp((e.speed - 4) / 11, 0, 1);
        man.land(e.speed);
        if (clearly) fx.landing(p.pos, k);
        if (mine) rig.land(e.speed);
        if (!quiet) sound.land(at, k);
        break;
      }
      case 'slide':
        if (clearly) fx.landing(p.pos, 0.5);
        if (!quiet) sound.slide(at);
        break;
      case 'mantle':
        if (!quiet) sound.mantle(at);
        break;
      case 'equip':
        if (!quiet) sound.equip(at);
        break;
      case 'forgeStart':
        if (!quiet) sound.forge(at);
        break;
      case 'forgeCancel':
        if (mine) sound.denied();
        break;
      case 'forged':
        for (let i = 0; i < 18 && clearly; i++) fx.ember(man.muzzle, 1.6);
        if (!quiet) sound.forged(at);
        break;
      case 'melt':
        for (let i = 0; i < 14 && clearly; i++) fx.ember(man.joints[8], 0.6);
        if (!quiet) sound.melt(at);
        break;
      case 'alloy':
        if (p.alive && clearly && !film) for (let i = 0; i < 16; i++) fx.ember(man.joints[1], 1.2);
        if (!quiet && (mine || p.alive)) sound.alloy(at, e.tier);
        if (mine) hud.tookAlloy(e.alloy, e.tier);
        break;
      case 'smelt':
        if (!quiet) sound.smelt(at);
        // Hands full: the panel makes way for the fight.
        if (mine) controls.shop = false;
        break;
      case 'refused':
        if (mine) {
          sound.denied();
          hud.refuse(world, e.alloy, e.no);
        }
        break;
      case 'dump':
        if (clearly) fx.landing(p.pos, 0.3);
        if (!quiet) sound.dump(at);
        break;
      case 'dig':
        if (clearly) fx.fly(e.pos, () => men[id].joints[5], 0.045);
        if (!quiet) sound.bead(at, mine);
        if (mine) hud.gain(0);
        break;
      case 'pickup':
        for (let i = 0; i < (e.value > 20 ? 6 : 1) && clearly; i++)
          fx.fly(e.pos, () => men[id].joints[2], 0.06);
        if (mine) {
          sound.pickup(e.value);
          hud.gain(e.value);
        }
        break;
      case 'wall':
        fx.landing(e.pos, 0.7);
        if (mine) rig.shake(0.18);
        if (!quiet) sound.wall(at);
        break;
    }
    return;
  }
  switch (e.t) {
    case 'impact':
      fx.impact(e.pos, e.normal, e.lead);
      if (!quiet) sound.impact(e.pos, e.metal);
      break;
    case 'hit':
      men[e.to].hit(e.dir, e.dmg);
      fx.burst(e.pos, e.dir, e.clang ? STEEL : colorOf(e.to), e.head ? 12 : 7, 3.4);
      if (quiet) break;
      if (e.clang) sound.clang(e.to ? (e.from ? e.pos : 'ui') : null);
      if (e.from === 0 && e.to) {
        hud.hit(e.head ? 'head' : '', e.dmg);
        sound.hit(e.head, world.players[e.to].hp / 100);
      } else if (e.to === 0) {
        hud.hurt(e.dmg);
        if (e.from) hud.cues.hit(e.from, world.players[e.from].pos, e.dmg);
        rig.shake(0.16 + e.dmg / 130);
        sound.hurt();
      }
      break;
    case 'death': {
      fall(e);
      if (e.p === 0) drowned = !!e.fall;
      if (e.fall) splash(e.pos);
      else fx.burst(e.pos, e.dir, colorOf(e.p), 26, 5.5);
      if (quiet) break;
      if (e.fall) sound.quench(e.p === 0 ? null : e.pos);
      else sound.death(e.p === 0 ? null : e.pos);
      if (world.players.length > 2) hud.kill(e.by, e.p, e);
      if (e.by === 0 && e.p) {
        hud.hit('kill', 0);
        sound.kill(e.run);
        if (e.badges.length) {
          hud.earned(e.badges);
          sound.badge(e.badges.length);
        }
        rig.shake(0.3);
      } else if (e.p === 0) {
        deadFor = 0;
        rig.shake(0.6);
        // Nobody else's eyes to see it through when it was your own doing.
        if (ghosts.length && e.by) fell = { by: e.by, at: world.time };
        if (e.fall && !e.by && world.phase === 'live') hud.banner(S.fellIn, '', 2);
        if (world.comesBack)
          hud.banner(fill(S.killedBy, { name: cast[e.by].name }), ' ', world.outOf(0) ? 2.5 : world.respawn);
      }
      break;
    }
    case 'wallGone':
      for (let i = 0; i < 16; i++) {
        const o = (Math.random() - 0.5) * 2.2,
          y = e.pos.y + Math.random() * 1.7;
        fx.puff(
          { x: e.pos.x + Math.cos(e.yaw) * o, y, z: e.pos.z - Math.sin(e.yaw) * o },
          { x: 0, y: 0.2, z: 0 },
          0.1,
          2,
        );
      }
      fx.burst({ ...e.pos, y: e.pos.y + 1 }, { x: 0, y: 0.4, z: 0 }, 0x59616e, 16, 3);
      if (!quiet) sound.wallGone(e.pos, e.mined);
      break;
    case 'tile':
      rubble(e.pos);
      if (!quiet) sound.tile(e.pos);
      break;
    case 'crumble':
      if (quiet) break;
      hud.banner(S.crumble, S.crumbleNote, 2.4);
      rig.shake(0.4);
      sound.tick(true);
      break;
    case 'zone':
      if (quiet) break;
      if (e.did === 'open') {
        hud.banner(S.pointOpen, world.teams > 2 ? S.pointMostNote : S.pointOpenNote, 1.6);
        sound.tick(true);
      } else if (e.did === 'held') {
        claims.set(0, world.time);
        if (e.team) sound.lost();
        else if (stoodOn(world.zoneAt())) sound.taken();
        else sound.held();
      }
      break;
    case 'post':
      if (quiet) break;
      hud.took(e.i, css(teamColor(e.team)), e.by);
      claims.set(e.i, world.time);
      if (e.team === 0 && stoodOn(world.posts[e.i].at)) {
        hud.banner(fill(S.postYours, { name: postName(e.i) }), '', 1.5);
        sound.taken();
      } else if (e.team === 0) sound.held();
      // With more than two teams, what two others do to each other is theirs to hear.
      else if (e.from === 0 || world.teams === 2) sound.lost();
      break;
    case 'flag': {
      if (quiet) break;
      const side = e.by < 0 ? -1 : world.teamOf(e.by);
      hud.flag(e.did, `#${teamColor(e.team).toString(16).padStart(6, '0')}`, e.by);
      if (e.did === 'scored') {
        hud.banner(
          fill(S.flagScored, { name: S.teamNames[side] }),
          fill(S.flagScoredNote, { name: cast[e.by].name }),
          2,
        );
        if (world.phase === 'live') sound.sting(side === 0, false);
      } else if (e.did === 'taken' && e.team === 0) {
        hud.banner(S.flagTaken, fill(S.flagTakenNote, { name: cast[e.by].name }), 1.8);
        sound.lost();
      } else if (e.did === 'taken' && side === 0) {
        if (e.by === 0) hud.banner(S.flagYou, world.flags[0].away ? S.flagWait : S.flagCarry, 1.8);
        sound.held();
      } else if (e.did === 'back' && e.team === 0) {
        hud.banner(S.flagBack, '', 1.4);
        sound.tick(true);
      } else if (e.did === 'dropped' && side === 0) sound.lost();
      break;
    }
    case 'phase':
      if (e.phase === 'countdown') freshRound();
      if (quiet) {
        if (e.phase === 'matchOver') demo(staged, world.arena);
        break;
      }
      if (e.phase === 'countdown') hud.banner(fill(S.round, { n: world.round }), roundNote(), 2.6);
      if (e.phase === 'live') {
        hud.banner(S.go, '', 0.7);
        sound.tick(true);
      }
      if (e.phase === 'over') {
        const won = e.winner === 0,
          last = world.wins[e.winner] >= world.winsNeeded;
        if (!last)
          hud.banner(
            won
              ? S.roundWon
              : world.teams > 2
                ? fill(S.roundTo, { name: world.solo ? cast[e.winner].name : S.teamNames[e.winner] })
                : S.roundLost,
            won ? S.roundWonNote : S.roundLostNote,
            3,
          );
        sound.sting(won, last);
      }
      if (e.phase === 'matchOver') {
        if (!net) finish(e.winner);
        else {
          overSeen = true;
          endOnline();
        }
      }
      break;
  }
}

/** Broken floor, hot from the lead in it. */
function rubble(at: V3) {
  const spot = () => ({
    x: at.x + (Math.random() - 0.5) * 1.3,
    y: at.y + Math.random() * 2,
    z: at.z + (Math.random() - 0.5) * 1.3,
  });
  for (let i = 0; i < 12; i++) fx.puff(spot(), { x: 0, y: -0.4, z: 0 }, 0.13, 1.6);
  for (let i = 0; i < 6; i++) fx.burst(spot(), { x: 0, y: -0.2, z: 0 }, COLOR.platform, 3, 2.4);
  for (let i = 0; i < 8; i++) fx.ember(spot(), 0.8);
}
function splash(at: V3) {
  for (let i = 0; i < 5; i++) fx.burst({ ...at, y: 0.5 }, { x: 0, y: 1.1, z: 0 }, COLOR.hot, 9, 5);
  for (let i = 0; i < 20; i++) fx.ember({ ...at, y: 0.5 + Math.random() }, 2.4);
}

/** The match goes on behind a replay. Only what must not be missed gets through. */
function unseen(e: Ev) {
  if (show) return;
  if (e.t === 'zone') {
    if (e.did === 'held') present(e);
  } else if (e.t === 'flag' || e.t === 'post') present(e);
  else if ((e.t === 'alloy' || e.t === 'refused') && !e.p) present(e);
  else if (e.t === 'phase' || (e.t === 'spawn' && e.p === 0)) {
    endFilm();
    present(e);
  } else if (e.t === 'spawn') men[e.p].reset();
  else if (e.t === 'death') {
    fall(e);
    if (world.players.length > 2) hud.kill(e.by, e.p, e);
  }
}

/** Rolls the replay once you have seen yourself fall, fitted into the wait you have anyway. */
function startFilm() {
  const { by, at } = fell!;
  fell = null;
  const spare =
    world.comesBack && !world.outOf(0)
      ? world.backIn(0)
      : world.phase === 'over'
        ? ROUND.over - deadFor
        : 3.4;
  film = tape.cut(at - (spare - 0.4), at + 0.4, by);
  if (!film) return;
  fx.clear();
  rig.snap();
  for (const m of ghosts) m.reset();
  // Online nobody is told how much lead the others have.
  hud.film(cast[by], keyOf('skip'), !net, film.builds[by]);
  filmBy = by;
  filmSight = new Sight();
}
let filmBy = 0;
/** What could be hidden behind at that point of the replay. */
function boxesThen(f: Film) {
  const a = world.arena,
    hp = f.tiles;
  if (!groundThen || groundThen.arena !== a || groundThen.hp !== hp) {
    const gone = new Set(hp && a.tiles ? a.tiles.filter((_, i) => !hp[i]) : []);
    groundThen = { arena: a, hp, boxes: gone.size ? a.boxes.filter(b => !gone.has(b)) : a.boxes };
  }
  return [...groundThen.boxes, ...f.scene(world, []).walls.map(w => w.box)];
}
let groundThen: { arena: World['arena']; hp: World['tiles']; boxes: Box[] } | null = null;
function endFilm() {
  if (!film) return;
  film = null;
  fx.clear();
  rig.snap();
  for (const m of ghosts) m.setOpacity(0);
  hud.film(null);
  if (!show) return;
  show = false;
  sound.matchOver(true);
  if (concluded) results(concluded());
}

// ---- the play of the game, and everyone's best moments

const seatOf = (id: number) => net?.remote(id) ?? id,
  idOf = (seat: number) => net?.local(seat) ?? seat;
/** The match is over. Its best play comes first, then the results. */
function conclude(r: () => Report) {
  concluded = r;
  held = { report: r, until: performance.now() + 2600 };
  const { title, sub } = r();
  hud.banner(title, sub, 9);
}
function gotPlays(best: Clip | null, all: About[], from: Reel | null = null) {
  plays = { all, clips: new Map(best ? [[best.by, best]] : []), best: best?.by ?? -1, from };
  if (held) {
    held = null;
    if (!best || !startPlay(best)) results(concluded!());
  } else if (concluded && !show) results(concluded());
}
/** Each frame: whether something waited for has come, or never will. */
function awaitPlays() {
  const now = performance.now();
  if (wanted && now > wanted.until) {
    wanted = null;
    menus.watching(-1);
  }
  if (!held || now < held.until) return;
  held = null;
  results(concluded!());
}
function watchPlay(id: number) {
  const seat = seatOf(id),
    clip = plays?.clips.get(seat) ?? plays?.from?.clip(seat);
  if (clip) {
    plays!.clips.set(seat, clip);
    return void startPlay(clip);
  }
  if (!online.say({ t: 'moment', seat })) return;
  wanted = { seat, until: performance.now() + 5000 };
  menus.watching(id);
}
/** Plays somebody's best moment through their eyes. False if it can't be. */
function startPlay(clip: Clip) {
  try {
    film = develop(clip, world, net ? { local: idOf, team: t => net!.team(t) } : undefined);
  } catch (e) {
    console.error(e);
    return false;
  }
  wanted = null;
  show = true;
  filmBy = idOf(clip.by);
  filmSight = new Sight();
  menus.close();
  fx.clear();
  rig.snap();
  for (const m of ghosts) m.reset();
  hud.banner('', '', 0);
  sound.matchOver(false);
  hud.film(cast[filmBy], keyOf('skip'), false, film.builds[filmBy], {
    title: clip.by === plays?.best ? S.playOfGame : S.bestMoment,
    note: sayPlay(clip),
  });
  return true;
}

/** One frame of the replay, seen over the killer's shoulder. */
function showFilm(dt: number) {
  const f = film!;
  const events = f.play(dt),
    // The match has moved on since, and so may have what stands in the way.
    boxes = show ? boxesThen(f) : world.boxes,
    cast = f.players(),
    eye = cast[filmBy];
  cast.forEach((p, i) => {
    const g = ghosts[i];
    if (g.dead && p.alive) g.reset();
    if (g.dead) g.updateRagdoll(boxes, dt);
    else g.update(p, vec(p.pos), dt);
  });
  if (world.dim) {
    const then = f.scene(world, boxesThen(f));
    filmSight.update(cast, eye, eye.team, f.t, dt, then);
    filmSight.settle(
      eye,
      cast.map(p => p.pos),
      dt,
      then,
    );
  }
  const clearly = (id: number) => !world.dim || filmSight.shows(id);
  cast.forEach((p, i) =>
    ghosts[i].setOpacity(
      (p.alive || ghosts[i].dead) && !p.hidden ? (world.dim ? (filmSight.plain[i] ?? 1) : 1) : 0,
      p === eye ? own(p) : world.glimpse(eye, p),
    ),
  );
  for (const e of events) {
    if (e.t === 'shot') {
      const look = SHOT_LOOK[e.weapon],
        g = ghosts[e.p];
      g.shot(look.kick);
      fx.muzzle(g.muzzle, g.gunDir, look.flash, rig.camera);
      for (const end of e.ends) fx.tracer(g.muzzle, end, look.tracer);
      if (e.p === filmBy) rig.kick(WEAPONS[e.weapon].kick * 0.75);
      sound.shot(e.weapon, e.p === filmBy ? null : cast[e.p].pos);
    } else if (e.t === 'swing') {
      const q = cast[e.p],
        at = e.p === filmBy ? null : q.pos;
      blowFrom(q, ghosts[e.p], cast, e.hit, e.p === filmBy);
      sound.swing(at);
      if (e.hit) sound.blow(at);
    } else if (e.t === 'impact') {
      fx.impact(e.pos, e.normal, e.lead);
      sound.impact(e.pos, e.metal);
    } else if (e.t === 'hit') {
      ghosts[e.to].hit(e.dir, e.dmg);
      if (clearly(e.to)) fx.burst(e.pos, e.dir, e.clang ? STEEL : colorOf(e.to), e.head ? 12 : 7, 3.4);
      if (e.from === filmBy) sound.hit(e.head, cast[e.to].hp / 100);
    } else if (e.t === 'death') {
      ghosts[e.p].die(vec(e.pos), vec(e.dir), e.force, DT);
      if (e.fall) {
        splash(e.pos);
        sound.quench(e.pos);
      } else {
        if (clearly(e.p)) fx.burst(e.pos, e.dir, colorOf(e.p), 26, 5.5);
        sound.death(e.pos);
      }
    } else if (e.t === 'tile') {
      rubble(e.pos);
      sound.tile(e.pos);
    } else if (e.t === 'jump') ghosts[e.p].jump();
    else if (e.t === 'land') ghosts[e.p].land(e.speed);
    else if (e.t === 'slide') {
      if (clearly(e.p)) fx.landing(cast[e.p].pos, 0.5);
    } else if (e.t === 'wall') {
      fx.landing(e.pos, 0.7);
      sound.wall(e.pos);
    }
  }
  rig.follow(eye, vec(eye.pos), eye.yaw, eye.pitch, boxes, dt);
  if (eye.alive) ghosts[filmBy].setOpacity(rig.clearance, own(eye));
  if (f.done) endFilm();
  return eye;
}

function footstep(id: number, pos: V3, speed: number) {
  if (film) return;
  stepSide = !stepSide;
  if (speed > 6.5 && shows(id))
    fx.puff({ x: pos.x, y: pos.y + 0.05, z: pos.z }, { x: 0, y: 0.25, z: 0 }, 0.035, 0.5);
  if (mode === 'menu') return;
  const p = world.players[id],
    soft = p.crouching || world.quiet(p);
  if (!soft || id === 0)
    sound.step(id === 0 ? null : pos, soft ? speed * 0.4 : speed, stepSide, world.noise(p));
}

/** How plainly somebody made of glass shows to themself and their friends: enough to tell that it works. */
const own = (p: Player) => 1 - 0.62 * p.veil;

// ------------------------------------------------------------------ frame

const project = new THREE.Vector3();
let prevT = performance.now();

function frame(now: number) {
  requestAnimationFrame(frame);
  const gap = now - prevT;
  prevT = now;
  tick(Math.min(0.1, gap / 1000));
  perf.frame(gap, simMs, drawMs);
  tuneQuality(gap);
  // Time spent hidden or in a menu says nothing about how the match runs.
  if (mode === 'menu' || paused || ended || gap > 1000) return;
  if ((ranFor += gap) < TELL) return;
  ranFor = 0;
  tellRunning(
    { ...perf.lately, ping: net?.net.ping },
    { mode, online: !!net, quality: saved.quality, software },
  );
}
/** Milliseconds of play between one word on how it runs and the next. */
const TELL = 30_000;
let ranFor = 0;
const placeName = () => Object.entries(MAPS).find(([, a]) => a === world.arena)?.[0] ?? 'generated';
/** What is on and how it runs, to go with feedback. */
function gameState() {
  const round = (n?: number) => Math.round((n ?? 0) * 10) / 10,
    { frame, worst, cpu, gpu } = perf.lately;
  return {
    mode,
    game: world.rules,
    extras: EXTRAS.filter(e => world[e]).join(', ') || 'none',
    map: placeName(),
    online: !!net || !!online.room,
    round: world.round,
    quality: saved.quality,
    sharpness: round(sharp),
    theme: saved.theme,
    controller: controls.pad,
    card: perf.card,
    frameMs: round(frame),
    worstFrameMs: round(worst),
    cpuMs: round(cpu),
    window: `${innerWidth} x ${innerHeight}`,
    ...(gpu !== undefined && { gpuMs: round(gpu) }),
    ...(net && { pingMs: Math.round(net.net.ping) }),
  };
}

// ---- the fog of war: who you can make out, and from where

/** What somebody, and their team, can make out. Yours is one, and the killer's in a replay another. */
class Sight {
  /** How plainly each player shows, 0 to 1. */
  plain: number[] = [];
  /** Until when they still do after stepping out of sight. */
  private until: number[] = [];
  private glance = 0;
  private reach = 0;
  private eye: V3 | null = null;

  shows(id: number) {
    return (this.plain[id] ?? 1) > 0.5;
  }
  update(people: Player[], me: Player, team: number, time: number, dt: number, w = world) {
    if ((this.glance -= dt) <= 0) {
      this.glance = 1 / 30;
      const eyes = people.filter(p => p.alive && p.team === team);
      for (const q of people) if (q.alive && !q.hidden && w.spotted(eyes, q)) this.until[q.id] = time + 0.25;
    }
    people.forEach((q, i) => {
      const to = q === me || this.until[i] > time ? 1 : 0,
        was = this.plain[i] ?? to;
      // Whoever falls in sight stays in sight, and the other way round.
      this.plain[i] = q.alive ? clamp(was + Math.sign(to - was) * dt * 9, 0, 1) : was;
    });
  }
  /** Looks out from these eyes, where that body is drawn. */
  settle(from: Player, feet: V3[], dt: number, w = world) {
    const far = Math.min(NIGHT.day, w.sight(from)),
      at = feet[from.id];
    this.reach = this.reach ? lerp(this.reach, far, 1 - Math.exp(-dt * 10)) : far;
    this.eye = { x: at.x, y: eyeOf(from).y - from.pos.y + at.y, z: at.z };
    this.draw(feet, dt, w);
  }
  /** Lays the fog as last seen from there. */
  draw(feet: V3[], dt: number, w = world) {
    stage.setHour(Math.max(0, w.hour), w.dark, this.reach);
    stage.mist.look(
      !world.fog || !this.eye
        ? null
        : {
            eye: this.eye,
            far: this.reach,
            seen: feet.filter((_, i) => this.plain[i] > 0.5),
            time: performance.now() / 1000,
          },
      dt,
    );
  }
}
/** Whether you have been told that it is dark. */
let told = false;
let mySight = new Sight(),
  filmSight = new Sight();
const shows = (id: number) => !world.dim || mode === 'menu' || mySight.shows(id);
function peer(dt: number) {
  const me = world.players[0],
    // Through your own eyes, or those of whoever you are watching. Until you are back, what you saw last stays.
    from = me.alive ? me : watched >= 0 ? world.players[watched] : null;
  if (!world.dim || mode === 'menu') {
    stage.mist.look(null);
    stage.setHour(0, 0, Infinity);
    return;
  }
  mySight.update(world.players, me, (from ?? me).team, world.time, dt);
  // A replay lays its own, from the killer's eyes.
  if (film) return;
  if (from) mySight.settle(from, shown, dt);
  else mySight.draw(shown, dt);
}

/** Who is out of sight, online, and has to appear afresh. */
let vanished: boolean[] = [];
let simMs = 0,
  drawMs = 0;

/** Out of lead: the next step switches you to the pistol. */
let fallBack = false;

function tick(real: number) {
  const t0 = performance.now();
  controls.trades = world.trades && mode !== 'menu' && !ended;
  controls.smelt = world.players[0].smelt;
  if (!controls.trades) controls.shop = false;
  controls.poll(real, aimedAt >= 0);
  // Online the match goes on whatever you have open.
  const dt = paused && !net ? 0 : real;
  acc += dt;
  while (acc >= DT) {
    acc -= DT;
    const me =
      mode === 'menu'
        ? bots[0]!.update(world, DT)
        : ended || (net && paused)
          ? { ...emptyInput(), yaw: controls.yaw, pitch: controls.pitch }
          : controls.sample(aim);
    if (mode !== 'menu' && !ended) {
      me.select ??= cycle(world.players[0], controls.swap) ?? (fallBack ? 'pistol' : null);
      controls.swap = 0;
    }
    const lead = world.players[0].lead;
    if (me.dump && lead < 1 && world.players[0].alive && mode !== 'menu') {
      sound.short(0);
      hud.lack(S.actions.dump, S.lackNone, 0);
    }
    if (net) net.step(me, performance.now());
    else
      world.step(
        world.players.map((p, i) =>
          i ? (bots[i]?.update(world, DT) ?? { ...emptyInput(), yaw: p.yaw }) : me,
        ),
      );
    const events = world.events;
    world.events = [];
    if (!net || !ended)
      fallBack =
        saved.pistolWhenOut &&
        ranDry(
          world.players[0],
          lead,
          events.some(e => e.t === 'dry' && e.p === 0),
        );
    if (ghosts.length && !net) tape.record(world, events);
    if (reel) {
      reel.saw(events);
      reel.step();
      if (!ended) pace?.step();
    }
    if (net) said.push(...events);
    for (const e of events) film ? unseen(e) : present(e);
    if (mode !== 'menu' && !ended) running(lead, events, me.heal);
    if (lesson?.watch(events)) {
      sound.held();
      if (!lesson.step) endLesson();
    }
  }
  if (lesson) tellLesson();
  if (net) follow(net, real);
  if (reel && ended && (overFor += dt) >= PLAY.after) {
    const all = reel.finish(),
      from = reel;
    reel = null;
    gotPlays(all.length ? from.clip(all[0].by) : null, all, from);
  }
  awaitPlays();

  simMs = performance.now() - t0;
  const alpha = acc / DT,
    me = world.players[0];
  // Others are drawn between their last two steps. You are drawn where you will be by now, a step sooner.
  const ahead = mode !== 'menu' && me.alive && !me.mantle ? 1 + alpha : alpha;
  world.players.forEach((p, i) => {
    if (net && i) shown[i].set(p.pos.x, p.pos.y, p.pos.z);
    else
      shown[i].set(
        lerp(p.prev.x, p.pos.x, i ? alpha : ahead),
        lerp(p.prev.y, p.pos.y, alpha),
        lerp(p.prev.z, p.pos.z, i ? alpha : ahead),
      );
    if (net && !i) shown[0].add(project.set(net.off.x, net.off.y, net.off.z));
    const man = men[i];
    if (p.hidden) return void (vanished[i] = true);
    man.dress(world.builds[i]);
    ghosts[i]?.dress((film ?? world).builds[i]);
    man.show(
      // The local body turns with the mouse at display rate, not at tick rate.
      i === 0 && mode !== 'menu'
        ? Object.assign(Object.create(p), { yaw: controls.yaw, pitch: controls.pitch })
        : p,
      shown[i],
      world.boxes,
      dt,
      vanished[i],
    );
    vanished[i] = false;
    if (!film) ambient(i, dt);
  });

  const turn = controls.watch;
  controls.watch = 0;
  let mate: Player | undefined;
  if (mode === 'menu') {
    // High and wide enough to read as a match, leaning towards whoever is fighting.
    const { arena } = world;
    onlooker.update(world, shown, dt);
    // Over the dividing wall rather than through it, and never down a shaft after someone.
    if (isDeep(arena)) rig.orbit(arena.centre, arena.half * 0.8, Math.max(15, arena.half), 0.07, [], dt);
    else rig.orbit(onlooker.at, onlooker.radius, onlooker.radius * 0.62, 0.07, [], dt);
    men[0].setOpacity(1);
  } else if (me.alive) {
    rig.follow(me, shown[0], controls.yaw, controls.pitch, world.boxes, dt);
    men[0].setOpacity(rig.clearance * (me.safe > 0 ? 0.55 : 1), own(me));
  } else {
    // Watch your own fall, then somebody who is still in it.
    deadFor += dt;
    if (fell && deadFor > 0.45 && !ended) startFilm();
    const alone = world.solo && world.players.length > 2;
    if ((mode === 'teams' || alone) && !film && deadFor > 1.8 && (!world.comesBack || world.outOf(0)))
      // What you pressed before there was anyone to watch doesn't count.
      mate = toWatch(world, watched, watched < 0 ? 0 : turn);
    // Your choice cuts straight there. When they go down, the camera travels to the next.
    if (mate && turn && watched >= 0 && mate.id !== watched) rig.snap();
    watched = mate?.id ?? -1;
    if (!film && !mate && drowned) rig.watch(men[0].joints[2], dt);
    else if (!film)
      rig.orbit(
        mate ? shown[mate.id] : men[0].joints[2],
        mate ? 5 : 3.6,
        mate ? 2.6 : 2,
        0.35,
        world.boxes,
        dt,
      );
    if (world.comesBack && world.phase === 'live' && !world.outOf(0))
      hud.note(fill(S.backIn, { n: Math.max(1, Math.ceil(world.backIn(0))) }));
    men[0].setOpacity(1);
  }
  hud.watch(
    mate ? cast[mate.id] : null,
    mate && watchable(world).length > 1 ? [keyOf('aim'), keyOf('fire')] : null,
  );
  peer(dt);
  const looker = !me.alive && watched >= 0 ? world.players[watched] : me;
  world.players.forEach(
    (p, i) =>
      i &&
      men[i].setOpacity(
        p.hidden
          ? 0
          : (p.alive && p.safe > 0 ? 0.55 : 1) * (world.dim && mode !== 'menu' ? (mySight.plain[i] ?? 1) : 1),
        !p.alive ? 1 : mode === 'menu' || p.team === looker.team ? own(p) : world.glimpse(looker, p),
      ),
  );
  const shot = film,
    eye = film ? showFilm(dt) : null;
  if (film) for (const m of men) m.setOpacity(0);

  const cam = rig.camera,
    focal = canvas.clientHeight / 2 / Math.tan((cam.fov * Math.PI) / 360);
  controls.zoom = rig.zoom * (me.ads ? saved.aimSensitivity : 1);
  let blocked: { x: number; y: number } | null = null;
  if (mode !== 'menu' && me.alive) blocked = updateAim(cam);
  const eighths = me.alive && world.phase === 'live' && !paused ? controls.planning() : null,
    plan = eighths === null ? null : world.planWall(me, { aim, wallAimed: true, wallTurn: eighths });
  stage.plan(plan);
  hud.plan = !plan
    ? ''
    : plan.ok
      ? fill(S.wallPlan, { key: keyOf('aim') })
      : me.lead < world.wallCost(me)
        ? fill(S.wallLead, { n: world.wallCost(me) })
        : S.wallNoRoom;

  // What is drawn: the match as it is, or as it was at this point of the replay.
  const scene = film && shot ? shot.scene(world, world.boxes) : world;
  stage.update(scene, cam.position, dt);
  fx.night = mode === 'menu' ? 0 : scene.dark;
  for (const list of [men, ghosts]) for (const m of list) m.night = fx.night;
  setEvening(mode !== 'menu' && world.dark > 0.5);
  if (mode !== 'menu' && !film && world.phase === 'live' && evening && !told) {
    told = true;
    hud.banner(S.nightTitle, S.nightNote, 2.4);
  }
  stage.zones(
    scene.zone
      ? [
          {
            at: scene.zoneAt(),
            open: scene.zone.open,
            color: zoneColor(scene.zone),
            t: scene.time,
            flash: flash(0, scene.time),
          },
        ]
      : scene.posts.map((q, i) => ({
          flash: flash(i, scene.time),
          at: q.at,
          open: true,
          color: heldBy(q.team),
          t: scene.time,
          taking: q.contested
            ? { color: FOUGHT, k: q.k }
            : q.k > 0
              ? { color: heldBy(q.by), k: q.k }
              : undefined,
        })),
  );
  const actors = film && shot && world.flags.length ? shot.players() : null;
  stage.flags(
    scene.flags.map((f, team) => {
      const by = f.by < 0 ? null : (actors ?? world.players)[f.by];
      return {
        home: f.home,
        at: by ? (actors ? by.pos : shown[f.by]) : f.pos,
        color: teamColor(team),
        how: by ? 'out' : f.away ? 'down' : 'home',
        yaw: by ? (f.by || actors || mode === 'menu' ? by.yaw : controls.yaw) : 0,
        // Through a scope your own back isn't there.
        show: !by || (actors ? f.by !== filmBy : f.by !== 0) || rig.scoped < 0.3,
      };
    }),
    world.time,
  );
  fx.update(dt);
  loops(me);
  // Hear from your own head, facing where the camera faces. Once you are down, hear from the camera.
  if (me.alive) ears.set(shown[0].x, shown[0].y + 1.5, shown[0].z);
  else ears.copy(cam.position);
  sound.listen(ears, cam.getWorldDirection(project));
  sound.check(performance.now());
  voice.update(id => (net && world.players[people.indexOf(id)]?.pos) || null);
  const speaking = voice.heard,
    notice = performance.now() < voiceSaid.until ? voiceSaid.text : '';
  hud.voices(voice.talking, net ? speaking.map(id => people.indexOf(id)).filter(i => i > 0) : [], notice);
  if (online.room) menus.talk(voice.talking, speaking, voice.mic, keyOf('talk') || S.aKey);
  if (mode !== 'menu' && world.phase === 'countdown' && !paused) {
    const n = Math.ceil(world.phaseT);
    if (n < lastTick) {
      lastTick = n;
      sound.tick(false);
    }
  }
  // Where the picture faces, which isn't where you aimed once you are down and the camera circles.
  cam.getWorldDirection(project);
  const facing = me.alive ? controls.yaw : Math.atan2(-project.x, -project.z);
  if (mode !== 'menu') hud.update(world, facing, blocked, focal, rig.scoped, dt, film && eye);
  if (mode !== 'menu') {
    hud.trade(world, controls.shop, controls.pad ? controls.mark : -1);
    const seen = film ? [] : bodies(cam),
      then = film?.players();
    hud.tags(scene, then ? named(cam, film!, then) : tagged(cam, seen), then);
    const marks =
      film || world.phase !== 'live'
        ? []
        : world.zone
          ? spots(cam)
          : world.posts.length
            ? postSpots(cam)
            : flagSpots(cam);
    const mid = middle();
    for (const m of marks) m.alpha = clearance(patch(m.x, m.y + 26, 44, 48), seen, mid);
    hud.spots(marks);
    hud.posts(world.posts.map(postMark));
    hud.emotes(me.alive && !film ? controls.emoting() : null);
    hud.grab(controls.active && !controls.locked && !controls.pad);
  }
  const t1 = performance.now();
  perf.beginGpu();
  stage.render(
    renderer,
    cam,
    mode === 'menu' ? project.copy(onlooker.at) : eye ? vec(eye.pos) : shown[0],
    fx.light,
  );
  perf.endGpu();
  drawMs = performance.now() - t1;
}

/** Online: takes in what the server said, and moves everyone else on. */
let said: Ev[] = [];
function follow(c: Client, real: number) {
  const now = performance.now();
  c.update(now, real);
  let events = world.events;
  world.events = [];
  // Back after the page was asleep: only what still matters, not every sound of the last minute.
  if (real >= 0.1 && events.length > 30)
    events = events.filter(
      e => e.t === 'phase' || (e.t === 'spawn' && !e.p) || (e.t === 'death' && !world.players[e.p].alive),
    );
  if (ghosts.length) tape.record(c.record(real), said.concat(events));
  said = [];
  for (const e of events) film ? unseen(e) : present(e);
}

const teamColor = (t: number) => colorOf(world.players.find(p => p.team === t)!.id);
const FOUGHT = 0xe8a020;
const heldBy = (t: number) => (t < 0 ? 0xffffff : teamColor(t));
const stoodOn = (at: V3) => world.players[0].alive && world.within(world.players[0], at);
/** 1 as a point changes hands, gone within a second. */
function flash(i: number, at: number) {
  const past = at - (claims.get(i) ?? -9);
  return past < 0 || past > 0.9 ? 0 : (1 - past / 0.9) ** 2;
}
/** White while nobody has it, gold while it is fought over, else the color of whoever holds it. */
const zoneColor = (z: Zone) => (z.contested ? FOUGHT : heldBy(z.team));
/** Pixels from the place marked up to the middle of its mark. */
const MARK_LIFT = 30;
/** Where on screen to mark a place: over it, or at the nearest edge when it is out of the picture. */
function pin(cam: THREE.PerspectiveCamera, at: V3, up: number) {
  const w = canvas.clientWidth,
    h = canvas.clientHeight;
  project.set(at.x, at.y + up, at.z).applyMatrix4(cam.matrixWorldInverse);
  const behind = project.z > -0.1;
  if (behind) project.z = -0.1;
  project.applyMatrix4(cam.projectionMatrix);
  // Lifted by its own size: from afar that is more than a body, and it would hide whoever stands there.
  let x = project.x,
    y = behind ? -1 : project.y + (2 * MARK_LIFT) / h;
  const edge = Math.max(Math.abs(x) / (1 - 110 / w), Math.abs(y) / 0.72);
  if (edge > 1) {
    x /= edge;
    y /= edge;
  }
  return { x: ((x + 1) / 2) * w, y: ((1 - y) / 2) * h };
}
/** Every flag but the one on your own back. With one there, your stand is where to go. */
function flagSpots(cam: THREE.PerspectiveCamera): Spot[] {
  const me = shown[0],
    mine = world.carried(0);
  const list = world.flags.flatMap((f, team): Spot[] => {
    if (team === mine) return [];
    const at = f.by < 0 ? f.pos : shown[f.by],
      far = Math.hypot(at.x - me.x, at.z - me.z);
    // Close enough to see for yourself.
    if (far < 5 && !f.away) return [];
    // Your own people have their name over them already: the mark goes above it, and says no more.
    const named = f.by > 0 && world.teamOf(f.by) === 0,
      spot = pin(cam, at, f.by < 0 ? 3 : 2.9);
    return [
      {
        x: spot.x,
        y: spot.y - (named ? 30 : 0),
        next: false,
        color: `#${teamColor(team).toString(16).padStart(6, '0')}`,
        far: named ? 0 : far,
        t: f.t,
        flag: f.by >= 0 ? 'out' : f.away ? 'down' : 'home',
      },
    ];
  });
  if (mine >= 0 && world.flags[0].away)
    list.push({
      ...pin(cam, world.flags[0].home, 1),
      next: false,
      color: `#${teamColor(0).toString(16).padStart(6, '0')}`,
      far: Math.hypot(world.flags[0].home.x - me.x, world.flags[0].home.z - me.z),
      t: 0,
    });
  return spread(list);
}
/** Several off the same side: each waits below the last. */
function spread(list: Spot[]) {
  const down = [...list].sort((a, b) => a.y - b.y);
  down.forEach((b, i) => {
    for (const a of down.slice(0, i)) if (Math.abs(a.x - b.x) < 44 && b.y - a.y < 56) b.y = a.y + 56;
  });
  return list;
}
/** How a point stands in domination, for its marks. */
const postMark = (q: Post, i: number): PostMark => ({
  name: postName(i),
  color: q.team < 0 ? '' : css(teamColor(q.team)),
  taker: q.contested ? css(FOUGHT) : q.by < 0 ? '' : css(teamColor(q.by)),
  k: q.contested ? 1 : q.k,
});
/** Every point in domination but the one you are on: the line under the score tells of that. */
function postSpots(cam: THREE.PerspectiveCamera): Spot[] {
  const me = shown[0];
  return spread(
    world.posts.flatMap((q, i): Spot[] => {
      const far = Math.hypot(q.at.x - me.x, q.at.z - me.z) - ZONE.radius;
      if (far < 0 && world.players[0].alive) return [];
      return [
        { ...pin(cam, q.at, 2.6), next: false, color: '', far: Math.max(0, far), t: 0, post: postMark(q, i) },
      ];
    }),
  );
}
/** The point, and soon the next one. */
function spots(cam: THREE.PerspectiveCamera): Spot[] {
  const z = world.zone!,
    me = shown[0];
  const list = (z.open && z.t < ZONE.ahead ? [0, 1] : [0]).map(k => {
    const at = world.zoneAt(k);
    return {
      ...pin(cam, at, 2.6),
      next: k === 1 || !z.open,
      color: k ? '#ffffff' : `#${zoneColor(z).toString(16).padStart(6, '0')}`,
      far: Math.max(0, Math.hypot(at.x - me.x, at.z - me.z) - ZONE.radius),
      t: z.t,
    };
  });
  // Both off the same side: the next one waits below.
  const [a, b] = list;
  if (b && Math.abs(a.x - b.x) < 60 && Math.abs(a.y - b.y) < 50) b.y = a.y + 50;
  return list;
}

const middle = () => ({ x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 });
/**
 * Where on screen people are, by id, so nothing is written over them. Only those really in view: a mark that made way
 * for somebody behind a wall, or nearly gone in glass, would give them away.
 */
function bodies(cam: THREE.PerspectiveCamera): Patch[] {
  const me = world.players[0],
    w = canvas.clientWidth,
    h = canvas.clientHeight,
    out: Patch[] = [];
  world.players.forEach((p, id) => {
    if (!id || !p.alive || p.hidden || !shows(id) || world.glimpse(me, p) < 0.5) return;
    const s = shown[id],
      tall = headOf(p).y - p.pos.y + 0.25;
    project.set(s.x, s.y, s.z).project(cam);
    if (project.z > 1) return;
    const x = ((project.x + 1) / 2) * w,
      feet = ((1 - project.y) / 2) * h;
    project.set(s.x, s.y + tall, s.z).project(cam);
    const top = ((1 - project.y) / 2) * h;
    if (x < 0 || x > w || feet < 0 || top > h) return;
    const open = [tall - 0.25, tall * 0.5].some(up => {
      const to = sub(v3(s.x, s.y + up, s.z), cam.position);
      return !raycast(world.boxes, cam.position, norm(to), Math.hypot(to.x, to.y, to.z));
    });
    if (open) out[id] = patch(x, feet, Math.max(8, (feet - top) * 0.45), feet - top);
  });
  return out;
}

let aimedAt = -1;
function tagged(cam: THREE.PerspectiveCamera, seen: Patch[]): Tag[] {
  const me = world.players[0],
    out: Tag[] = [];
  if (world.players.length === 2) return out;
  const mid = middle();
  world.players.forEach((p, id) => {
    if (!id || !p.alive || p.hidden || !shows(id) || (p.team !== me.team && !(me.alive && id === aimedAt)))
      return;
    project.set(shown[id].x, shown[id].y + headOf(p).y - p.pos.y + 0.38, shown[id].z).project(cam);
    if (project.z > 1) return;
    const x = ((project.x + 1) / 2) * canvas.clientWidth,
      y = ((1 - project.y) / 2) * canvas.clientHeight - 3,
      scale = tagScale(dist(cam.position, shown[id])),
      wide = (cast[id].name.length * 7.5 + (world.builds[id] ? 40 : 6)) * scale,
      others = seen.filter((_, i) => i !== id);
    out.push({
      id,
      x,
      y,
      scale,
      alpha: clearance(patch(x, y, wide, 21 * scale), others, mid, id === aimedAt),
    });
  });
  return out;
}

/**
 * In a replay, everyone the camera can see, so it is clear who is who. Never through walls: you may still have a match
 * to play against them. Nor in the fog, or made of glass, where whoever it is seen through couldn't tell either.
 */
function named(cam: THREE.PerspectiveCamera, f: Film, people: Player[]): Tag[] {
  const eye = people[filmBy],
    boxes = show ? boxesThen(f) : world.boxes,
    from = v3(cam.position.x, cam.position.y, cam.position.z);
  return people.flatMap(p => {
    if (!p.alive || p.hidden || (world.dim && !filmSight.shows(p.id)) || world.glimpse(eye, p) < 0.5)
      return [];
    // Down a scope their own head is where you are looking from.
    if (p === eye && rig.scoped > 0.3) return [];
    const head = headOf(p),
      clear = [head, v3(p.pos.x, p.pos.y + p.height * 0.5, p.pos.z)].some(
        at => !raycast(boxes, from, norm(sub(at, from)), dist(at, from)),
      );
    if (p !== eye && !clear) return [];
    project.set(head.x, head.y + 0.38, head.z).project(cam);
    return project.z > 1
      ? []
      : {
          id: p.id,
          x: ((project.x + 1) / 2) * canvas.clientWidth,
          y: ((1 - project.y) / 2) * canvas.clientHeight - 3,
          scale: tagScale(dist(from, p.pos)),
          // Names are what a replay is watched with, so none of them fade.
          alpha: 1,
        };
  });
}

/** What is under the crosshair, and whether something near the body blocks the shot. */
function updateAim(cam: THREE.PerspectiveCamera) {
  const look = dirFrom(controls.yaw, controls.pitch + rig.pitchKick),
    me = world.players[0];
  // Start level with the body, so cover between the camera and the player is never the target.
  const skip = Math.max(
    0,
    (me.pos.x - cam.position.x) * look.x +
      (me.pos.y + 1.4 - cam.position.y) * look.y +
      (me.pos.z - cam.position.z) * look.z,
  );
  const from = add(cam.position, look, skip);
  const wall = raycast(world.boxes, from, look, 120);
  let t = wall ? wall.t : 80;
  aimedAt = -1;
  for (const q of world.enemies(me)) {
    const body = q.alive && !q.hidden && shows(q.id) ? rayPlayer(from, look, q) : null;
    if (body && body.t < t) {
      t = body.t;
      aimedAt = q.id;
    }
  }
  aim = add(from, look, Math.max(1.2, t));
  const o = world.shotOrigin(me),
    to = sub(aim, o),
    hit = raycast(world.boxes, o, norm(to), 120);
  if (!hit || hit.t > dist(aim, o) - 0.7) return null;
  const at = add(o, norm(to), hit.t);
  project.set(at.x, at.y, at.z).project(cam);
  return { x: ((project.x + 1) / 2) * canvas.clientWidth, y: ((1 - project.y) / 2) * canvas.clientHeight };
}

/** Who you are watching while you are out. */
let watched = -1;
/** You went into the melt. */
let drowned = false;

let drip: number[] = [];
function ambient(i: number, dt: number) {
  const p = world.players[i],
    man = men[i];
  if (!p.alive || !shows(i) || (drip[i] += dt) < 0.03) return;
  // Smoke off a barrel that is starting to spoil the aim.
  if (WEAPONS[p.weapon].heat && p.heat > HEAT.free && Math.random() < p.heat * 0.5)
    fx.puff(man.muzzle, { x: 0, y: 0.7, z: 0 }, 0.012 + p.heat * 0.014, 0.25);
  drip[i] = 0;
  if (p.healing > 0.3) {
    fx.ember(man.joints[5], 0.9);
    if (Math.random() < 0.5) fx.ember(man.joints[2], 0.5);
  }
  if (p.forge) fx.ember(man.joints[5], 0.8);
  if (world.alloys) {
    if (p.smelt) fx.ember(man.joints[1], 0.5 + p.smeltT / ALLOY.time);
    if (p.stoke > 0) fx.ember(man.muzzle, 0.7);
    if (p.rush > 0) for (const k of [11, 14]) fx.glint(man.joints[k], 0xe4eaf0);
    // Even nearly gone, glass catches the light now and then.
    if (p.veil > 0.5 && Math.random() < 0.05)
      fx.glint(man.joints[Math.random() < 0.5 ? 1 : 2], 0xa9e6ee, 0.1);
  }
  if (p.sliding)
    fx.puff(
      { x: p.pos.x, y: p.pos.y + 0.05, z: p.pos.z },
      { x: p.vel.x * 0.2, y: 0.5, z: p.vel.z * 0.2 },
      0.06,
    );
}

const ears = new THREE.Vector3();
sound.blocked = p => {
  // Stop short, and lift off the floor, so a sound on a surface isn't blocked by that surface.
  const to = v3(p.x - ears.x, p.y + 0.5 - ears.y, p.z - ears.z),
    d = Math.hypot(to.x, to.y, to.z);
  return d > 1 && !!raycast(world.boxes, ears, norm(to), d - 0.7);
};
for (const t of ['pointerdown', 'keydown'] as const)
  addEventListener(t, () => sound.start(), { capture: true });

function loops(me: World['players'][0]) {
  const on = mode !== 'menu' && !paused && !film;
  const v = Math.hypot(me.vel.x, me.vel.y, me.vel.z);
  // Healing and forging are heard on yourself, and from the nearest other player doing it.
  const others = world.enemies(me).concat(world.players.filter(p => p !== me && p.team === me.team));
  const nearest = (busy: (p: World['players'][0]) => boolean) =>
    others
      .filter(p => p.alive && !p.hidden && busy(p))
      .sort((a, b) => dist(a.pos, me.pos) - dist(b.pos, me.pos))[0];
  const healer = nearest(p => p.healing > 0.2),
    smith = nearest(p => !!p.forge || p.smelt > 0);
  const heal = me.alive && me.healing > 0.2 ? 1 : 0,
    forge = me.alive && (me.forge || me.smelt) ? 1 : 0;
  sound.setLoop('slide', on && me.sliding ? 0.09 : 0, 500 + v * 80);
  sound.setLoop('wind', on ? 0.012 + clamp((v - 7) / 9, 0, 1) * 0.07 : 0.008, 320 + v * 42);
  sound.setLoop('sizzle', on ? heal * 0.075 + forge * 0.03 : 0);
  sound.setLoop('forge', on ? forge * 0.3 : 0);
  sound.setLoop('sizzleFar', on && healer ? 0.16 : 0, undefined, healer?.pos);
  sound.setLoop('forgeFar', on && smith ? 0.45 : 0, undefined, smith?.pos);
}

// ------------------------------------------------------------------ menus

function report(title: string, sub: string): Report {
  const order = world.players
    .map(p => p.id)
    .sort(
      (a, b) =>
        (world.solo && !world.comesBack ? world.wins[b] - world.wins[a] : 0) ||
        world.kills[b] - world.kills[a] ||
        world.deaths[a] - world.deaths[b] ||
        a - b,
    );
  const rows = world.players.length > 2 ? order : [];
  return {
    title,
    sub,
    stats: (mode === 'range' ? [0] : order).map(id => ({
      ...cast[id],
      you: id === 0,
      stats: statsNow()[id],
      recap: recap?.[id],
    })),
    rows: rows.map(id => ({
      ...cast[id],
      id,
      kills: world.kills[id],
      deaths: world.deaths[id],
      you: id === 0,
    })),
    plays: (plays?.all ?? []).map(p => ({
      id: idOf(p.by),
      name: cast[idOf(p.by)].name,
      best: p.by === plays!.best,
      note: sayPlay(p),
    })),
  };
}
/** What wins this match, in a few words. */
const aimOf = () =>
  world.rules === 'rounds'
    ? fill(S.rulesRounds, { n: world.winsNeeded })
    : fill(
        world.rules === 'point'
          ? world.teams > 2
            ? S.pointMostStart
            : S.pointStart
          : world.rules === 'domination'
            ? S.postStart
            : world.rules === 'flag'
              ? S.flagStart
              : S.ffaStart,
        { n: world.target },
      );
const text = (k: string) => (S as unknown as Record<string, string>)[k];
const score = () =>
  mode === 'teams'
    ? (world.comesBack ? world.points : world.wins)
        .map((n, t) => `${S.teamNames[t]} ${Math.floor(n)}`)
        .join(', ')
    : `${S.you} ${world.wins[0]}, ${cast[1].name} ${world.wins[1]}`;

/** Seconds since the match was over. */
let overFor = 0;
function finish(winner: number) {
  endFilm();
  ended = true;
  recap ??= pace?.finish(world.players.map((_, i) => i === 0)) ?? null;
  overFor = 0;
  sound.matchOver(true);
  typing.close();
  controls.active = false;
  controls.release();
  if (document.pointerLockElement) document.exitPointerLock();
  const won = winner === 0;
  bank(won);
  finished({ mode, won, online: !!net });
  if (mode === 'ffa') {
    sound.sting(won, true);
    const title = won ? S.matchWon : fill(S.won, { name: cast[winner].name });
    conclude(() => {
      const r = report(title, ''),
        n = r.rows.findIndex(q => q.you);
      r.sub = fill(S.place, { place: S.places[n], n: r.rows.length });
      return r;
    });
  } else {
    if (world.comesBack) sound.sting(won, true);
    const title = won
        ? S.matchWon
        : fill(S.won, { name: mode === 'teams' ? S.teamNames[winner] : cast[1].name }),
      sub = score();
    conclude(() => report(title, sub));
  }
}

/** After a match: another one, or online whatever comes next there. */
function results(r: Report) {
  if (!net) return menus.ended(r);
  menus.over(r, {
    next: ending?.next ? Math.max(1, Math.round(ending.next - (performance.now() - ending.at) / 1000)) : 0,
    home: !!online.room?.home,
    room: !inPublic,
    go: () => toRoom(),
  });
}

// ------------------------------------------------------------------ voice chat

/** People you don't want to hear, by the server's number for them. Lasts for this visit. */
const muted = new Set<number>();
let people: number[] = [], // who sits in each seat of the match, by your numbering
  talkKey = false;
const voiceSaid = { text: '', until: 0 };
function tellVoice(text: string) {
  voiceSaid.text = text;
  voiceSaid.until = performance.now() + 2500;
}
/** With others, in the room or in a match. */
const together = () => !!net || !!online.room;
voice.send = b => together() && online.speak(b);
voice.changed = () => {
  menus.voiceNews();
  if (voice.mic === 'blocked') tellVoice(S.micBlocked);
  if (voice.mic === 'none') tellVoice(S.micNone);
};
/** Puts the switch, the key and the match together. The microphone is let go whenever it can't be needed. */
function chat() {
  online.voice(saved.voice, [...muted]);
  if (!saved.voice) voice.hush();
  if (!saved.voice || !together()) return voice.release();
  voice.talk(talkKey, saved.mic === 'always');
}
function talk(on: boolean) {
  if (on === talkKey) return;
  talkKey = on;
  // After a refusal, pressing the key asks again.
  if (on && together() && saved.voice && (voice.mic === 'blocked' || voice.mic === 'none'))
    void voice.listen();
  chat();
}
function voiceKey(code: string, down: boolean) {
  const a = controls.actionOf(code);
  // In a match while playing, and in the room and over the results, where there is nothing else to press it for.
  const can = together() && (controls.active || !net || ended);
  if (a === 'talk') talk(down && can);
  if (a !== 'hush' || !down || !can) return;
  saved.voice = !saved.voice;
  tellVoice(saved.voice ? S.voiceOn : S.voiceOff);
  save();
}
addEventListener('keydown', e => !e.repeat && voiceKey(e.code, true));
addEventListener('keyup', e => voiceKey(e.code, false));
addEventListener('mousedown', e => voiceKey(`Mouse${e.button}`, true));
addEventListener('mouseup', e => voiceKey(`Mouse${e.button}`, false));
addEventListener('blur', () => talk(false));

// ------------------------------------------------------------------ text chat

/** When Esc last closed the chat. The same press also frees the mouse, which is no reason to pause. */
let escapedAt = -Infinity,
  chatHinted = false;
const justEscaped = () => performance.now() - escapedAt < 150;
const typing = new Chat(document.querySelector('#hud .chat')!, {
  send: text => online.say({ t: 'chat', text }),
  opened: () => {
    controls.active = false;
    controls.release();
  },
  closed: escaped => {
    if (escaped) escapedAt = performance.now();
    if (mode === 'menu' || paused || ended) return;
    controls.active = true;
    controls.release();
    if (!escaped && !controls.locked && document.hasFocus()) holdMouse();
  },
});
/** Opens the chat, if this is the key for it. */
function chatKey(code: string) {
  if (controls.actionOf(code) !== 'chat' || !controls.active) return;
  if (net) typing.show();
  else tellVoice(S.chatOffline);
}
addEventListener('keydown', e => !e.repeat && chatKey(e.code));
addEventListener('mousedown', e => chatKey(`Mouse${e.button}`));

// ------------------------------------------------------------------ online

let net: Client | null = null;
/** What the server said about the end of the match, and whether you have seen it happen yet. */
let ending: { winner: number; next: number; at: number } | null = null,
  overSeen = false;
/** The room you were last told of is a public one. */
let inPublic = false;
const online = new Online({
  room(r) {
    chat();
    menus.voiceNews();
    const was = inPublic;
    inPublic = !!r?.open;
    if (!r) return;
    if (net && was && !r.open) {
      // Back with the party: you or its leader asked for it, or a friend was waiting for your duel to end.
      ending = null;
      toMenu(r.options);
    }
    // During a match the room is out of sight. Results stay until you leave them or the next match starts.
    if (net) {
      if (ending) Object.assign(ending, { next: r.next, at: performance.now() });
      return menus.nextIn(r.next, !!r.home);
    }
    menus.room(r);
  },
  start(c, seats, options) {
    menus.leftRoom();
    menus.news('');
    ending = null;
    overSeen = false;
    said = [];
    // Back in the same match after a dropped connection: its totals are still being counted.
    const again = !!net && !ended && net.start.match === c.start.match,
      was = paused;
    if (again) banked = true;
    else bank();
    net = c;
    bots = [];
    enter(
      options.mode,
      c.world,
      seats.map((_, i) => seats[c.remote(i)]),
    );
    people = seats.map((_, i) => seats[c.remote(i)].id);
    chat();
    if (!chatHinted && keyOf('chat')) typing.note(fill(S.chatHint, { key: keyOf('chat') }));
    chatHinted = true;
    if (again && was) pause();
  },
  voice(b) {
    if (together() && saved.voice) voice.hear(b, id => !muted.has(id));
  },
  seats(list) {
    if (!net) return;
    const mine = list.map((_, i) => list[net!.remote(i)]);
    people = mine.map(s => s.id);
    seated(mine);
    menus.voiceNews();
    hud.setCast(world, cast);
  },
  stats(list) {
    if (!net) return;
    net.told = net.mine(list);
    if (paused && !ended) menus.refresh(menuReport());
  },
  end(winner, stats, next, recaps) {
    if (!net) return;
    net.told = net.mine(stats);
    recap = recaps ? net.mine(recaps) : null;
    ending = { winner: net.team(winner), next, at: performance.now() };
    endOnline();
    // The last shot is normally seen first. If word of it never comes, don't wait for it.
    setTimeout(() => {
      if (!ending || ended) return;
      overSeen = true;
      endOnline();
    }, 1200);
  },
  plays(best, all) {
    if (net) gotPlays(best, all);
  },
  moment(clip) {
    plays?.clips.set(clip.by, clip);
    // Something else may have been chosen since.
    if (wanted?.seat === clip.by && !show) startPlay(clip);
  },
  chat(id, text) {
    const i = people.indexOf(id);
    if (!net || i < 0 || !text || muted.has(id)) return;
    typing.say(i, cast[i].name, cast[i].color, text);
  },
  slow: () => typing.slow(),
  lost(now) {
    menus.news(now ? S.reconnecting : '');
  },
  closing() {
    menus.news(S.closing);
    setTimeout(() => menus.news(''), 9000);
  },
  problem(p) {
    menus.news('');
    const r = online.room;
    if (r && !net) return menus.room(r, p);
    // Still in the room, which tries again by itself or has somebody who can.
    if (r) {
      toMenu();
      return menus.room(r, p);
    }
    toMenu();
    menus.online('', p);
  },
});
function endOnline() {
  if (!ending || !overSeen || ended) return;
  finish(ending.winner);
}
/** Connects if need be, then asks for something. */
function go(ask: () => void) {
  menus.connecting();
  const { hat, hatColor, hatWay } = saved,
    t = timing('connect');
  online.trace = t.trace;
  online.open(saved.name, { hat: worn(hat, new Date()), hatColor, hatWay }).then(
    () => {
      t.done();
      ask();
    },
    () => {
      t.done(false);
      menus.online('', 'unreachable');
    },
  );
}
function goHome() {
  online.close();
  muted.clear();
  menus.leftRoom();
  menus.news('');
  toMenu();
}
function leaveRoom() {
  online.say({ t: 'leave' });
  goHome();
  menus.online();
}
function toRoom() {
  const r = online.room;
  toMenu(r?.options);
  if (r) menus.room(r);
}
const menuReport = () => {
  const r = report(
    net ? S.onlineMenu : S.paused,
    mode === 'range' ? S.range : mode === 'ffa' ? aimOf() : score(),
  );
  if (net) r.sub = S.onlineMenuNote;
  return r;
};
perf.ping = () => net?.net.ping;
perf.network = () =>
  net
    ? fill(S.netRow, {
        ping: Math.round(net.net.ping),
        late: Math.round(net.behind),
        by: online.by === 'udp' ? S.byUdp : S.byWs,
      })
    : undefined;

let pausedAt = 0;
function pause() {
  if (mode === 'menu' || paused || ended) return;
  paused = true;
  pausedAt = performance.now();
  typing.close();
  talk(false);
  if (net) online.say({ t: 'stats' });
  controls.active = false;
  controls.release();
  if (document.pointerLockElement) document.exitPointerLock();
  menus.paused(menuReport(), mode === 'range');
}

/** Back into the match. */
function resume() {
  menus.close();
  paused = false;
  capture();
}

function capture() {
  controls.active = true;
  controls.release();
  (document.activeElement as HTMLElement | null)?.blur();
  holdMouse();
}
/** Browsers refuse this from Esc itself and for about a second after it, so the next key or click tries again. */
function holdMouse() {
  // Raw mouse input where supported.
  const lock = canvas.requestPointerLock as (o?: object) => Promise<void> | undefined;
  const raw = lock.call(canvas, { unadjustedMovement: true });
  controls.raw = false;
  raw?.then(() => (controls.raw = true)).catch(() => lock.call(canvas)?.catch(() => {}));
}
/** Only its own key does this: at the moment you die you are still pressing others. */
function skipFilm() {
  if (film && !paused) endFilm();
  else skipStep();
}
addEventListener('mousedown', e => controls.actionOf(`Mouse${e.button}`) === 'skip' && skipFilm());
hud.onSkip = skipFilm;
canvas.addEventListener('mousedown', () => {
  if (controls.active && !controls.locked) capture();
});
document.addEventListener('pointerlockchange', () => {
  if (!document.pointerLockElement) {
    // Browsers keep the Esc that does this to themselves, so losing the mouse is how it shows.
    if (typing.open && document.hasFocus()) typing.escape();
    else if (controls.active && !justEscaped()) pause();
    // Granted only after the menu was opened again.
  } else if (!controls.active && !typing.open) document.exitPointerLock();
});
addEventListener('keydown', e => {
  if (e.code === 'F3') {
    e.preventDefault();
    if (!e.repeat) {
      saved.perf = PERF_VIEWS[(PERF_VIEWS.indexOf(saved.perf) + 1) % PERF_VIEWS.length];
      save();
      menus.perfNews();
    }
  }
  if (!e.repeat && (controls.actionOf(e.code) === 'skip' || (show && e.code === 'Escape'))) skipFilm();
  if (mode === 'menu' || ended) return;
  if (paused) return pausedKey(e);
  if (e.code === 'Escape' || (plainTab(e) && !controls.actionOf('Tab'))) {
    e.preventDefault();
    if (!e.repeat && !(e.code === 'Escape' && justEscaped())) pause();
  } else if (!e.repeat && controls.active && !controls.locked) holdMouse();
});
const plainTab = (e: KeyboardEvent) => e.code === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey;
/** The keys that opened the menu close it. The arrows move through it, since Tab no longer does. */
function pausedKey(e: KeyboardEvent) {
  if (!menus.canResume) return;
  const way = { ArrowUp: 'Pad12', ArrowDown: 'Pad13', ArrowLeft: 'Pad14', ArrowRight: 'Pad15' }[e.code];
  if (way) {
    e.preventDefault();
    return padMenu(overlay, way);
  }
  if (e.code !== 'Escape' && (!plainTab(e) || e.shiftKey || controls.actionOf('Tab'))) return;
  e.preventDefault();
  // Some browsers also report the Esc that let go of the mouse, which has just opened the menu.
  if (!e.repeat && performance.now() - pausedAt > 150) resume();
}
document.addEventListener('visibilitychange', () => {
  sound.mute(document.hidden);
  if (document.hidden) pause();
});

/** Drawn size relative to the screen's own pixels. Automatic quality moves it. */
let sharp = software ? 0.6 : 1;
function layout() {
  const w = innerWidth,
    h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2) * sharp);
  renderer.setSize(w, h, false);
  rig.covered = mode === 'menu' ? menus.covers : 0;
  rig.camera.aspect = w / Math.max(1, h);
  rig.camera.updateProjectionMatrix();
}
function setQuality() {
  const lite = software || saved.quality === 'fast',
    next = saved.quality === 'high' ? 1 : saved.quality === 'fast' ? 0.7 : software ? 0.6 : 1;
  perf.watch = saved.quality === 'auto' && !software;
  if (lite !== tier.lite) {
    tier.lite = lite;
    stage.light.quality();
  }
  if (saved.quality !== judged) {
    judged = saved.quality;
    resharpen(next);
  }
}
function resharpen(to: number) {
  if (Math.abs(to - sharp) < 0.01) return;
  sharp = to;
  layout();
}

/**
 * Keeps the frame rate up by drawing fewer pixels, and gives them back when there is room. The interface is never
 * scaled. With a graphics card its own timer says how busy it is. Without one, late frames are the only sign.
 */
let judged = '',
  gaps: number[] = [],
  steady = 0,
  tooFar = 9;
function tuneQuality(gap: number) {
  if (saved.quality !== 'auto' || document.hidden || gap > 400) return;
  gaps.push(gap);
  if (gaps.length < 45) return;
  gaps.sort((a, b) => a - b);
  const usual = gaps[gaps.length >> 1];
  gaps = [];
  // Without a card, spare time is worth more as headroom than as the last bit of sharpness.
  const floor = software ? 0.4 : 0.6,
    top = software ? 0.75 : 1;
  if (!software && perf.gpuMs >= 0) {
    const load = perf.gpuMs / Math.min(16.7, usual);
    if (load > 0.85) resharpen(Math.max(floor, sharp * 0.88));
    else if (load < 0.5) resharpen(Math.min(1, sharp * 1.1));
    return;
  }
  const goal = 17.2;
  if (usual > goal * 1.15 && perf.cpuMs < usual * 0.6) {
    // Remember what was too much, so it doesn't swing back and forth.
    if (steady < 0) tooFar = sharp;
    steady = 0;
    resharpen(Math.max(floor, sharp * Math.max(0.75, Math.sqrt(goal / usual))));
  } else if (usual < goal && ++steady > 5 && sharp * 1.1 < tooFar && sharp < top) {
    steady = -3;
    resharpen(Math.min(top, sharp * 1.1));
  }
}
addEventListener('resize', layout);

save();
// Key names follow the keyboard layout once the browser has told us what it is.
void readLayout().then(() => hud.setKeys(keyOf));
toMenu();
const invited = cleanCode(new URLSearchParams(location.search).get('room') ?? '');
if (invited) menus.online(invited);
requestAnimationFrame(frame);

if (import.meta.env.DEV) {
  Object.assign(window, {
    leadfall: {
      get film() {
        return film;
      },
      get world() {
        return world;
      },
      controls,
      sound,
      rig,
      get men() {
        return men;
      },
      menus,
      saved,
      perf,
      stage,
      finish,
      online,
      get net() {
        return net;
      },
      get shown() {
        return shown;
      },
      voice,
      fx,
      renderer,
      begin,
      tick,
      get aim() {
        return aim;
      },
      setPaused: (v: boolean) => {
        paused = v;
      },
    },
  });
}
