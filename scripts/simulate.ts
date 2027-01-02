/**
 * Plays thousands of bot matches without a screen and says how each mode and map plays.
 *   pnpm run simulate               every mode, map and skill
 *   pnpm run simulate ffa crucible  only rows whose name contains all of these words
 *   pnpm run simulate "duel|ffa6" normal   either of these, and normal
 *   pnpm run simulate --n=40        matches for each row (24)
 *   pnpm run simulate --set=WEAPONS.sniper.forge=90,STYLES.rusher.range=7   tries other numbers
 *   pnpm run simulate --save=a.json keep the numbers; --with=a.json shows them beside the new ones
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { Bot, dealStyles, SKILLS, STYLES } from '../src/ai/bot';
import {
  FOG,
  NIGHT,
  DT,
  POST,
  FFA,
  FLAG,
  HZ,
  LEAD,
  MELEE,
  MOVE,
  TEAM,
  WEAPON_ORDER,
  WEAPONS,
  ZONE,
} from '../src/sim/config';
import { ALLOY, ORE, PACE, spentOn, TREE } from '../src/sim/alloys';
import { isFree, raycast } from '../src/sim/arena';
import { generate, measure } from '../src/sim/mapgen';
import { breakfloorFor, madeFor, type MapId, MAPS } from '../src/sim/maps';
import { dist, norm, sub } from '../src/sim/math';
import { eyeOf, World, type WorldOptions } from '../src/sim/world';

interface Row {
  name: string;
  map: MapId | 'new';
  players: number;
  teams: number; // 0 is free-for-all
  skill: keyof typeof SKILLS;
  rules: WorldOptions;
}
type Sums = Record<string, number>;

const rows: Row[] = [];
for (const skill of ['easy', 'normal', 'hard'] as const) {
  const add = (
    mode: string,
    players: number,
    teams: number,
    rules: WorldOptions,
    maps: (MapId | 'new')[],
  ) => {
    for (const map of maps) rows.push({ name: `${mode} ${map} ${skill}`, map, players, teams, skill, rules });
  };
  const made = (p: number, t: number, flags = false) => [
    ...new Set([madeFor(p, t, flags) ?? 'new', 'new'] as const),
  ];
  add('duel', 2, 2, { rules: 'rounds', rounds: 4 }, ['foundry', 'anvil', 'breakfloor', 'new']);
  for (const p of [4, 6, 8, 10])
    add(`ffa${p}`, p, 0, { rules: 'ffa', target: 10, time: 600, respawn: 5 }, made(p, 0));
  add('ffa6', 6, 0, { rules: 'rounds', rounds: 3 }, [breakfloorFor(6, 0)]);
  for (const [t, n] of [
    [2, 2],
    [2, 3],
    [2, 4],
    [2, 5],
    [3, 2],
    [3, 3],
    [3, 5],
    [4, 2],
    [4, 3],
    [4, 5],
  ]) {
    const size = Array(t).fill(n).join('v');
    add(`rounds${size}`, t * n, t, { rules: 'rounds', rounds: 3 }, [
      ...made(t * n, t),
      breakfloorFor(t * n, t),
    ]);
    add(
      `lives${size}`,
      t * n,
      t,
      { rules: 'kills', target: 20, time: 600, respawn: 5, lives: 3 },
      made(t * n, t),
    );
    add(`kills${size}`, t * n, t, { rules: 'kills', target: 20, time: 600, respawn: 5 }, made(t * n, t));
    add(`point${size}`, t * n, t, { rules: 'point', target: 100, time: 600, respawn: 5 }, made(t * n, t));
    add(
      `domination${size}`,
      t * n,
      t,
      { rules: 'domination', target: 200, time: 600, respawn: 5 },
      made(t * n, t),
    );
    add(`flag${size}`, t * n, t, { rules: 'flag', target: 3, time: 600, respawn: 5 }, made(t * n, t, true));
  }
}

/** One match, as sums that can be added to other matches'. */
function play(r: Row, seed: number): Sums {
  const s: Sums = { matches: 1 },
    plus = (k: string, n = 1) => (s[k] = (s[k] ?? 0) + n),
    arena = r.map === 'new' ? generate(seed, { players: r.players, teams: r.teams }) : MAPS[r.map],
    w = new World(seed, { ...r.rules, players: r.players, teams: r.teams || r.players, arena }),
    styles = dealStyles(r.players, seed),
    styleOf = (i: number) => Object.entries(STYLES).find(([, v]) => v === styles[i])![0],
    bots: Bot[] = [];
  for (let i = 0; i < r.players; i++) bots.push(new Bot(i, SKILLS[r.skill], seed * 31 + i, bots, styles[i]));
  const n = r.players,
    born = Array(n).fill(0),
    met = Array(n).fill(false),
    hurtAt = Array.from({ length: n }, () => Array(n).fill(-99)),
    first: number[] = [];
  const cells = new Map<number, number>(),
    cell = (x: number, z: number) => Math.floor((x + 200) / 4) * 1000 + Math.floor((z + 200) / 4);
  let lastRound = -1,
    roundAt = 0,
    lead = 0; // the last team to take the lead in points
  const limit = HZ * 900;
  let t = 0;
  for (; w.phase !== 'matchOver' && t < limit; t++) {
    w.step(bots.map(b => b.update(w, DT)));
    let blow = -1;
    for (const e of w.events) {
      if (e.t === 'swing') blow = e.hit ? e.p : -1;
      if (e.t === 'shot') blow = -1;
      if (e.t === 'phase' && e.phase === 'live') {
        roundAt = w.time;
        born.fill(w.time);
        met.fill(false);
      }
      if (e.t === 'spawn') {
        born[e.p] = w.time;
        met[e.p] = false;
        const q = w.players[e.p];
        plus('spawns');
        if (
          w
            .enemies(q)
            .some(
              f =>
                f.alive &&
                !raycast(w.boxes, eyeOf(q), norm(sub(eyeOf(f), eyeOf(q))), dist(eyeOf(q), eyeOf(f))),
            )
        )
          plus('spawnSeen');
      }
      if (e.t === 'hit') {
        if (w.time - hurtAt[e.from][e.to] > 6) hurtAt[e.from][e.to] = w.time;
        for (const i of [e.from, e.to])
          if (!met[i]) {
            met[i] = true;
            first.push(w.time - born[i]);
          }
        // A blow is told of just before the hit it makes.
        plus(`dmg_${blow === e.from ? 'melee' : w.players[e.from].weapon}`, e.dmg);
      }
      if (e.t === 'death') {
        plus('kills');
        plus('ttk', Math.min(6, w.time - hurtAt[e.by][e.p]));
        plus('range', dist(w.players[e.by].pos, w.players[e.p].pos));
        hurtAt.forEach(h => (h[e.p] = -99));
        plus(`kill_${e.weapon}`);
        plus(`sk_${styleOf(e.by)}`);
        plus(`sd_${styleOf(e.p)}`);
        if (e.head) plus('heads');
        if (w.time - born[e.p] < 3) plus('quick');
        if (w.time - born[e.p] < 6) plus('soon');
        plus('life', w.time - born[e.p]);
        plus('ended', w.players[e.by].lead);
        if (w.players[e.by].hp < 50) plus('close');
      }
      if (e.t === 'phase' && e.phase === 'over') {
        plus('rounds');
        plus('roundT', w.time - roundAt);
        if (lastRound >= 0) {
          plus('again_n');
          if (e.winner === lastRound) plus('again');
        }
        lastRound = e.winner;
        // Sides swap every round, so this is the start, not the team.
        plus(`start_${(e.winner + w.round - 1) % w.teams}`);
      }
      if (e.t === 'flag') {
        plus(`f_${e.did}`);
        if (e.did === 'scored') plus(`ft_${w.teamOf(e.by)}`);
      }
      if (e.t === 'post') plus('posts');
      if (e.t === 'wall') plus('walls');
      if (e.t === 'forged') plus(`made_${e.weapon}`);
    }
    w.events.length = 0;
    if (w.phase !== 'live') continue;
    if (w.comesBack && r.teams) {
      const top = w.points.indexOf(Math.max(...w.points));
      if (top !== lead && w.points[top] > w.points[lead]) {
        lead = top;
        plus('swaps');
      }
    }
    if (w.zone?.open) {
      plus('zt');
      const inside = new Set(w.players.filter(p => p.alive && w.inZone(p)).map(p => p.team));
      plus(inside.size === 0 ? 'zEmpty' : inside.size > 1 ? 'zFight' : 'zHeld');
    }
    if (w.flags.length) {
      plus('ft');
      // Two sides holding each other's: neither can score.
      if (w.flags.every(f => f.away)) plus('fStuck');
    }
    if (t % 12) continue;
    for (const p of w.players) {
      if (!p.alive) continue;
      plus('pt');
      plus('leadHeld', p.lead);
      if (p.healing) plus('healT');
      if (Math.hypot(p.vel.x, p.vel.z) < 0.3 && !p.healing && !p.mantle) plus('still');
      if (p.pos.y > 1) plus('high');
      if (p.weapon === 'pistol' && !p.forge) plus('pistolT');
      if (bots[p.id].mode === 'fight') plus('fightT');
      cells.set(cell(p.pos.x, p.pos.z), (cells.get(cell(p.pos.x, p.pos.z)) ?? 0) + 1);
    }
  }
  plus('time', w.time);
  if (t >= limit || (w.comesBack && w.timeLeft <= 0)) plus('timeout');
  first.sort((a, b) => a - b);
  if (first.length) plus('contact', first[first.length >> 1]);
  const score = w.rules === 'rounds' ? w.wins : r.teams ? w.points : w.kills,
    order = [...score].sort((a, b) => b - a);
  if (order[0]) plus('margin', (order[0] - order[1]) / order[0]);
  const win = score.indexOf(order[0]);
  plus(`win_${win}`);
  if (r.players === 2) plus(`sw_${styleOf(win)}`);
  if (r.players === 2 && styleOf(0) !== styleOf(1)) for (const i of [0, 1]) plus(`sp_${styleOf(i)}`);
  for (const q of w.stats) {
    plus('healed', q.healed);
    plus('shots_melee', q.melee.shots);
    plus('hits_melee', q.melee.hits);
    plus('shot', q.leadShot);
    plus('guns', q.leadGuns);
    plus('wallLead', q.leadWalls);
    plus('picked', q.picked + q.dug);
    for (const g of WEAPON_ORDER) {
      plus(`shots_${g}`, q.guns[g].shots);
      plus(`hits_${g}`, q.guns[g].hits);
    }
  }
  if (w.alloys) {
    // All the ore each of them ever had, and the share of every alloy there is that it would buy.
    const got = w.ore.map((n, i) => (n + spentOn(w.builds[i])) / TREE).sort((a, b) => a - b);
    plus('tree', got.reduce((a, b) => a + b, 0) / n);
    plus('treeTop', got[n - 1]);
    plus('treeLow', got[0]);
    plus('treeFull', +(got[n - 1] >= 1));
  }
  // Floor nobody uses: a square seen less than a tenth as much as the usual one.
  let floor = 0,
    dead = 0;
  const all = [...cells.values()].reduce((a, b) => a + b, 0);
  for (let x = -arena.half + 2; x < arena.half; x += 4)
    for (let z = -arena.half + 2; z < arena.half; z += 4)
      if (isFree(arena.boxes, x, 0.05, z, 0.3, 1.7)) floor++;
  for (let x = -arena.half + 2; x < arena.half; x += 4)
    for (let z = -arena.half + 2; z < arena.half; z += 4)
      if (isFree(arena.boxes, x, 0.05, z, 0.3, 1.7) && (cells.get(cell(x, z)) ?? 0) < (all / floor) * 0.1)
        dead++;
  plus('dead', dead / floor);
  return s;
}

const per = (a: number | undefined, b: number | undefined) => (b ? (a ?? 0) / b : 0);
/** What the sums say, in the numbers worth reading. */
function read(s: Sums, teams: number) {
  const m = s.matches,
    wins = Object.keys(s).filter(k => k.startsWith('start_')),
    sides = wins.map(k => per(s[k], s.rounds)),
    kills = s.kills;
  const out: Record<string, number> = {
    length: per(s.time, m),
    timeout: per(s.timeout, m),
    contact: per(s.contact, m),
    killsMin: per(kills, s.time) * 60,
    ttk: per(s.ttk, kills),
    range: per(s.range, kills),
    life: per(s.life, kills),
    quick: per(s.quick, kills),
    soon: per(s.soon, kills),
    seen: per(s.spawnSeen, s.spawns),
    close: per(s.close, kills),
    margin: per(s.margin, m),
    fight: per(s.fightT, s.pt),
    still: per(s.still, s.pt),
    healT: per(s.healT, s.pt),
    high: per(s.high, s.pt),
    pistolT: per(s.pistolT, s.pt),
    lead: per(s.leadHeld, s.pt),
    healed: per(s.healed, kills),
    walls: per(s.walls, kills),
    dead: per(s.dead, m),
  };
  if (s.rounds) {
    out.roundT = per(s.roundT, s.rounds);
    out.again = per(s.again, s.again_n);
    out.side = Math.max(0, ...sides) - (teams ? 1 / teams : 0);
  }
  if (s.zt) {
    out.zHeld = per(s.zHeld, s.zt);
    out.zFight = per(s.zFight, s.zt);
    out.zEmpty = per(s.zEmpty, s.zt);
  }
  if (s.posts) out.posts = per(s.posts, m);
  if (s.ft) {
    out.taken = per(s.f_taken, m);
    out.scored = per(s.f_scored, m);
    out.back = per(s.f_back, m);
    out.stuck = per(s.fStuck, s.ft);
    // How much more the best team's place scores than an even share.
    out.best = Math.max(...[0, 1, 2, 3].map(k => per(s[`ft_${k}`], s.f_scored))) - 1 / teams;
  }
  if (s.tree) for (const k of ['tree', 'treeTop', 'treeLow', 'treeFull']) out[k] = per(s[k], m);
  if (s.swaps) out.swaps = per(s.swaps, m);
  for (const g of WEAPON_ORDER) {
    out[`k_${g}`] = per(s[`kill_${g}`], kills);
    out[`acc_${g}`] = per(s[`hits_${g}`], s[`shots_${g}`]);
  }
  out.k_melee = per(s.kill_melee, kills);
  out.acc_melee = per(s.hits_melee, s.shots_melee);
  out.blows = per(s.shots_melee, kills);
  for (const k of Object.keys(STYLES)) out[`kd_${k}`] = per(s[`sk_${k}`], s[`sd_${k}`]);
  return out;
}

const SHOWN = [
  'length',
  'timeout',
  'contact',
  'killsMin',
  'ttk',
  'range',
  'life',
  'quick',
  'soon',
  'seen',
  'close',
  'margin',
  'fight',
  'still',
  'healT',
  'high',
  'walls',
  'lead',
  'dead',
  'roundT',
  'again',
  'side',
  'zHeld',
  'zFight',
  'zEmpty',
  'posts',
  'taken',
  'scored',
  'back',
  'stuck',
  'best',
  'swaps',
  'tree',
  'treeTop',
  'treeLow',
  'treeFull',
  'k_pistol',
  'k_smg',
  'k_shotgun',
  'k_sniper',
  'k_melee',
  'acc_melee',
  'blows',
  'kd_rusher',
  'kd_marksman',
  'kd_builder',
  'kd_skirmisher',
];
const SHARE = new Set([
  'timeout',
  'quick',
  'soon',
  'seen',
  'close',
  'margin',
  'fight',
  'still',
  'healT',
  'high',
  'dead',
  'again',
  'side',
  'zHeld',
  'zFight',
  'zEmpty',
  'stuck',
  'best',
  'tree',
  'treeTop',
  'treeLow',
  'treeFull',
  'k_pistol',
  'k_smg',
  'k_shotgun',
  'k_sniper',
  'k_melee',
  'acc_melee',
]);
const show = (k: string, v: number | undefined) =>
  v === undefined
    ? ''
    : SHARE.has(k)
      ? `${Math.round(v * 100)}%`
      : v >= 100
        ? v.toFixed(0)
        : v >= 10
          ? v.toFixed(1)
          : v.toFixed(2);

async function main() {
  const args = process.argv.slice(2),
    flag = (k: string) => args.find(a => a.startsWith(`--${k}=`))?.slice(k.length + 3),
    words = args.filter(a => !a.startsWith('--')),
    n = Number(flag('n')) || 24,
    todo = rows.filter(r => words.every(w => w.split('|').some(q => r.name.includes(q))));
  if (args.includes('--maps')) {
    for (const [id, a] of Object.entries(MAPS)) {
      const m = measure(a);
      console.log(
        id,
        `${a.half * 2} m, open ${m.open.toFixed(2)}, reach ${m.reach.toFixed(3)}, sight ${m.sight.toFixed(1)}, long ${m.long.toFixed(3)}, ${a.boxes.length} boxes`,
      );
    }
    return;
  }
  const jobs = todo.flatMap(r =>
    Array.from({ length: n }, (_, k) => ({ row: rows.indexOf(r), seed: 1000 + k })),
  );
  // The biggest lobbies first, so no thread is left with one at the end.
  jobs.sort((a, b) => rows[b.row].players - rows[a.row].players);
  const sums = new Map<number, Sums>();
  const t0 = performance.now();
  // Leaves a third of the processor to whoever is using the computer.
  const threads = Math.min(jobs.length, Math.max(1, Math.floor(availableParallelism() * 0.7)));
  await Promise.all(
    Array.from(
      { length: threads },
      () =>
        new Promise<void>((ok, no) => {
          const w = new Worker(new URL(import.meta.url), {
            workerData: {
              set: flag('set') ?? '',
              fog: args.includes('--fog'),
              nightfall: args.includes('--nightfall'),
              alloys: args.includes('--alloys'),
            },
          });
          const next = () => {
            const j = jobs.shift();
            if (!j) {
              void w.terminate();
              return ok();
            }
            w.postMessage(j);
          };
          w.on('error', no);
          w.on('message', ({ row, sum }: { row: number; sum: Sums }) => {
            const s = sums.get(row) ?? {};
            for (const [k, v] of Object.entries(sum)) s[k] = (s[k] ?? 0) + v;
            sums.set(row, s);
            next();
          });
          next();
        }),
    ),
  );
  const got = Object.fromEntries(todo.map(r => [r.name, read(sums.get(rows.indexOf(r))!, r.teams)])),
    before = flag('with') ? (JSON.parse(readFileSync(flag('with')!, 'utf8')) as typeof got) : {};
  const keys = (flag('show')?.split(',') ?? SHOWN).filter(k => todo.some(r => got[r.name][k] !== undefined));
  console.log(['', ...keys].join('\t'));
  for (const r of todo) {
    console.log([r.name, ...keys.map(k => show(k, got[r.name][k]))].join('\t'));
    if (before[r.name]) console.log(['  before', ...keys.map(k => show(k, before[r.name][k]))].join('\t'));
  }
  if (flag('save')) writeFileSync(flag('save')!, JSON.stringify(got, null, 1));
  console.log(
    `${todo.length * n} matches in ${((performance.now() - t0) / 1000).toFixed(0)} s on ${threads} threads`,
  );
}

/** Changes tuning values for this run only: `WEAPONS.smg.damage=9`. */
function change(list: string) {
  const all: Record<string, unknown> = {
    WEAPONS,
    ALLOY,
    ORE,
    PACE,
    FOG,
    NIGHT,
    MELEE,
    LEAD,
    MOVE,
    ZONE,
    FFA,
    FLAG,
    POST,
    TEAM,
    SKILLS,
    STYLES,
  };
  for (const one of list.split(',').filter(Boolean)) {
    const [path, v] = one.split('='),
      keys = path.split('.'),
      last = keys.pop()!;
    const at = keys.reduce((o, k) => o[k] as Record<string, unknown>, all);
    if (!at || !(last in at)) throw new Error(`there is no ${path}`);
    at[last] = Array.isArray(at[last]) ? v.split('+') : Number(v);
  }
}

if (isMainThread) void main();
else {
  const o = workerData as { set: string; fog: boolean; nightfall: boolean; alloys: boolean };
  change(o.set);
  for (const r of rows) r.rules = { ...r.rules, fog: o.fog, nightfall: o.nightfall, alloys: o.alloys };
  parentPort!.on('message', ({ row, seed }: { row: number; seed: number }) =>
    parentPort!.postMessage({ row, sum: play(rows[row], seed) }),
  );
}
