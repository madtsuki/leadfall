/** Every number worth tuning lives here. */
export type WeaponId = 'pistol' | 'smg' | 'shotgun' | 'sniper';

export interface Weapon {
  id: WeaponId;
  name: string;
  forge: number; // lead to build
  perShot: number; // lead per trigger pull
  damage: number; // per pellet
  pellets: number;
  interval: number; // seconds between shots
  auto: boolean;
  spread: number; // base cone, radians
  adsSpread: number;
  bloom: number; // cone added per shot
  bloomMax: number;
  falloffStart: number;
  falloffEnd: number; // damage reaches 35% here
  kick: number; // camera recoil, radians
  selfPush: number; // shove on the shooter
  push: number; // shove on the victim, per pellet
  adsFov: number; // field of view when aiming, degrees
  heat: number; // barrel heat per shot, 1 is as hot as it gets
  scope: boolean; // aim through a scope instead of over the shoulder
}

export const WEAPONS: Record<WeaponId, Weapon> = {
  pistol: {
    id: 'pistol',
    name: 'Pistol',
    forge: 0,
    perShot: 0,
    damage: 15,
    pellets: 1,
    interval: 0.24,
    auto: false,
    spread: 0.008,
    adsSpread: 0.001,
    bloom: 0.012,
    bloomMax: 0.05,
    falloffStart: 18,
    falloffEnd: 42,
    kick: 0.016,
    selfPush: 0,
    push: 1.2,
    adsFov: 50,
    heat: 0,
    scope: false,
  },
  smg: {
    id: 'smg',
    name: 'SMG',
    forge: 40,
    perShot: 1,
    damage: 10,
    pellets: 1,
    interval: 0.08,
    auto: true,
    spread: 0.014,
    adsSpread: 0.006,
    bloom: 0.005,
    bloomMax: 0.04,
    falloffStart: 12,
    falloffEnd: 34,
    kick: 0.009,
    selfPush: 0,
    push: 0.5,
    adsFov: 50,
    heat: 1 / 28,
    scope: false,
  },
  shotgun: {
    id: 'shotgun',
    name: 'Shotgun',
    forge: 60,
    perShot: 4,
    damage: 10,
    pellets: 9,
    interval: 0.85,
    auto: false,
    spread: 0.062,
    adsSpread: 0.045,
    bloom: 0,
    bloomMax: 0,
    falloffStart: 6,
    falloffEnd: 20,
    kick: 0.055,
    selfPush: 6.5,
    push: 1.1,
    adsFov: 50,
    heat: 0,
    scope: false,
  },
  // One body shot leaves 20 HP, a headshot kills. Wild from the hip, exact through the scope.
  sniper: {
    id: 'sniper',
    name: 'Sniper',
    forge: 100,
    perShot: 10,
    damage: 80,
    pellets: 1,
    interval: 1.35,
    auto: false,
    spread: 0.055,
    adsSpread: 0,
    bloom: 0,
    bloomMax: 0,
    falloffStart: 200,
    falloffEnd: 300,
    kick: 0.06,
    selfPush: 1.5,
    push: 7,
    adsFov: 16,
    heat: 0,
    scope: true,
  },
};
export const WEAPON_ORDER: WeaponId[] = ['pistol', 'smg', 'shotgun', 'sniper'];

/** A blow with whatever gun is in hand. Four put someone down, or one finishes them off, and it costs no lead. */
export const MELEE = {
  damage: 30,
  reach: 2.2, // metres, from the middle of one body to the middle of the other
  facing: 0.5, // how squarely you must face them: 60 degrees to either side
  lunge: 1.2, // a blow that lands from further than this carries you in, at no more than a sprint
  interval: 0.7, // seconds between blows
  recover: 0.4, // until the gun can be used again, whichever gun that is
  afterShot: 0.5, // share of a gun's own interval to wait after firing it, so a blast and a blow never land as one
  push: 8,
};
/** What a kill was made with. */
export type Cause = WeaponId | 'melee';

export const MOVE = {
  halfWidth: 0.32,
  stand: 1.8,
  crouch: 1.0,
  slide: 1.0,
  run: 5.6,
  sprint: 8.2,
  crouchSpeed: 3,
  adsSpeed: 3.6,
  forgeSpeed: 3.2,
  digSpeed: 2.6,
  accel: 120, // full run in about 50 ms, a full reversal in under 100
  decel: 105,
  overspeedDecel: 9,
  sprintBuild: 70, // run to sprint in about 40 ms
  airAccel: 60,
  airBrake: 11, // let go of the keys in the air and you come down shorter
  gravity: 22,
  jump: 7.4,
  apexSpeed: 1.6,
  apexGravity: 0.55,
  fallGravity: 1.25, // coming down is quicker than going up, so jumps have weight
  coyote: 0.1,
  jumpBuffer: 0.12,
  step: 0.45,
  // A slide covers about 6 m in under 0.8 s: enough to cross a gap or reach cover, not a way to travel.
  slideBoost: 10.2,
  slidePush: 45,
  slideFriction: 9.2,
  slideSteer: 15, // sideways pull; keeps your speed
  slideBrake: 16, // extra stopping when you pull back
  slideMin: 0.3,
  slideEnd: 4.4,
  slideCooldown: 0.7,
  mantleMin: 0.35, // anything lower is stepped onto, in the air too
  mantleFacing: 0.5, // how squarely you must push at a wall to climb it: brushing along one never does
  mantleMax: 1.55,
  climb: 2.45, // highest ledge above where you last stood. Tall blocks are 3.2: out of reach from the floor, not from a crate
  mantleFree: 0.85, // a ledge this near is yours however you got up there, such as a shotgun jump
};

export const LEAD = {
  start: 100,
  loserStart: 125,
  winnerBase: 75,
  winnerCarryMax: 75,
  healPerSecond: 24,
  healWindup: 0.35,
  forgeTime: 1.6,
  digReach: 3.4,
  digInterval: 0.07,
  missReturn: 0.5,
  tile: 5, // in every piece of breakable floor
  wallCost: 25,
  wallHp: 160,
  wallRefund: 20,
  wallMineTime: 0.8,
  wallMax: 4,
  wallHeight: 1.9,
  wallLeft: 0.3, // share of its height a wall still has just before it is dug out
  wallNear: 1.5, // metres in front of you, for a quick build
  wallFar: 4, // the furthest you can aim one
  heavyFrom: 200,
  heavyFull: 400,
  heavySlow: 0.35,
  scrap: 25,
  scrapRespawn: 14,
  meltReturn: 0.5,
  maxSlugs: 500,
  dumpLoss: 0.1, // the least of a dumped load that is gone for good, and the most
  dumpLossMost: 0.15,
  dumpStep: 5, // percent: how finely the share to dump can be set
  dumpRest: 0.4, // seconds between dumps
};

/** Floor that can be shot away: four pistol shots, half a second of SMG, one shotgun blast or sniper shot. */
export const TILE = {
  size: 1.5, // across: two people wide, so a tunnel is a tight place to meet someone
  tall: 2, // one block out is a doorway you walk through upright, and a step you can still climb
  layers: 5,
  hp: 60,
};
/** Where people come back mid-match, and on the practice range, a patch shot out is back after this many seconds. */
export const PATCH = { mend: 20 };
/** A round on a breakable floor that goes on too long ends itself: the floor falls away from the outside in. */
export const CRUMBLE = { after: 75, over: 45, warn: 1.2 };

export const ROUND = { countdown: 3, over: 3.4, winsNeeded: 4 };
/** Free-for-all: respawn until someone gets there. */
/** Teams that come back after going down: first to a number of kills, or to seconds spent holding the point. */
export const TEAM = { kills: 20, points: 100 };
/** The point lets anyone in after `first` seconds, then moves every `stay`. The next one is shown `ahead` of time. */
export const ZONE = { radius: 4.2, first: 8, stay: 45, ahead: 10 };
/**
 * Domination: points that stay where they are, and stay yours after you leave. Each is as wide as ZONE says. One of you
 * takes `take` seconds, and each more there is worth `more` of another, up to `most` times as fast.
 */
export const POST = { score: 300, take: 6, more: 0.5, most: 2 };
/**
 * Capture the flag: reach another team's flag to take it, bring it to your own stand to score. A dropped one goes back
 * after `back` seconds, or as soon as its own team touches it. Everyone comes back near their own stand, where the
 * other side knows to wait, so there they can't be hurt for longer: `safe` seconds, or until they attack.
 */
export const FLAG = { score: 5, reach: 1.3, back: 20, safe: 2.5 };
export const FFA = { kills: 10, time: 600, respawn: 5, safe: 1.2, leftovers: 30 };
/** Map generation. Targets are read off the hand-made duel arena, then tuned by watching bot matches. */
export const MAP = {
  areaPerPlayer: 620, // square metres
  edge: 1.7, // open lane inside the outer wall
  tile: 11.5,
  tileMin: 9.2,
  areaPerModule: 210, // square metres of floor for each built-up tile
  laneCover: 0.3, // share of lanes that get something in them
  laneCoverMore: 0.04, // added per player over 6: longer lanes need more to break them up
  askew: 0.5, // share of cover that can stand on the diagonal and does
  scrapPerPlayer: 2.4,
  open: 0.83, // the hand-made arena's figure
  sight: 13,
  longMost: 0.105, // share of views over 30 m
  candidates: 14,
  candidatesMore: 7, // per player over 10: big floors are harder to get right
};
export const HEADSHOT = 1.7;
/** Spread left when fully crouched. Sliding doesn't count. */
export const CROUCH_SPREAD = 0.7;
/** Long bursts heat a barrel until shots wander. It never locks: easing off for a moment is always enough. */
export const HEAT = {
  free: 0.35, // no effect below this, so short bursts are untouched
  spread: 0.032, // cone added at full heat, radians
  rest: 0.2, // seconds off the trigger before it starts to cool
  cool: 0.65, // a second
};
/**
 * The fog of war, when a match has it. Someone is only shown to you while you, or a teammate, have a clear line to them
 * and they are near enough. Firing gives you away from any distance, but not through walls.
 */
export const FOG = {
  far: 20, // metres
  scope: 42, // while aiming a sniper
  shown: 1.2, // seconds a shot gives you away for
};
/**
 * Nightfall, when a match has it. The sun goes down as the match gets on, by the clock or the score, whichever is
 * further, and everyone sees less far. What is hot or worth lead gives light, and so gives away whoever is beside it.
 */
export const NIGHT = {
  from: 0.35, // how far into the match it starts to get dark
  full: 0.8, // and is as dark as it gets
  pace: 0.05, // the most of a match the sun catches up on in a second
  day: 90, // metres you see by day: all of any map
  far: 18, // by night
  scope: 2, // times as far while aiming a sniper
  glow: 3.5, // metres around a light that it shows you
  wall: 8, // seconds a cast wall glows
};
/** Lead runs out of you as you are hurt. The head never shrinks. */
export const THIN = { body: 0.29, least: 0.77 };
/** 120 steps a second: a key press reaches the screen sooner than at 60. */
export const HZ = 120;
export const DT = 1 / HZ;
