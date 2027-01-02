/** Warm chalk, ink and molten lead. Orange is reserved for things that are hot or worth lead. */
const DAY = {
  sky: 0xe9dfd0,
  zenith: 0xb9c4c9,
  /** The town beyond the walls. */
  far: 0xc9bdab,
  floor: 0xd9cfbf,
  block: 0xe6ddcf,
  platform: 0xcbbfad,
  stair: 0xd3c8b7,
  bound: 0xc2b8a8,
  line: 0x6d6457,
  you: 0x1b1d22,
  foe: 0x0105db,
  red: 0xa72905,
  green: 0x057705,
  /** The cloth round a rival's head. */
  band: 0xf4efe6,
  lead: 0x6f7886,
  /** What can't be broken, where most things can. */
  steel: 0x9a9690,
  /** What can be broken, where most things can't. */
  patch: 0xc98d5e,
  dust: 0xf3eadb,
  hot: 0xff8a2a,
  /** The fog of war, in its own shade and in the sun. */
  mist: 0xa4a9b0,
  mistLit: 0xf3efe8,
  /** Behind the pictures of hats. */
  tile: 0xeadfce,
};
/** The same place for a dark room: a dim map, and people light against it so they are as easy to see as by day. */
const NIGHT: typeof DAY = {
  sky: 0x1d2027,
  zenith: 0x0e1014,
  far: 0x191c22,
  floor: 0x3b3e45,
  block: 0x4b4e57,
  platform: 0x43464e,
  stair: 0x474a53,
  bound: 0x30333a,
  line: 0x9a9ca3,
  you: 0xefe8db,
  foe: 0x8ba6ff,
  red: 0xff7f86,
  green: 0x49c05b,
  band: 0x1b1d22,
  lead: 0x7d8796,
  steel: 0x5d5f66,
  patch: 0x80543a,
  dust: 0x777a82,
  hot: 0xff8a2a,
  mist: 0x1a1e2a,
  mistLit: 0x474f63,
  tile: 0x2a2d35,
};
/**
 * Free-for-all rivals each get their own colour. Orange stays reserved for lead. By day these stand out equally against
 * the map, lit and shaded (within 6% in real matches), so no colour is a disguise. By night they are all equally light,
 * for the same reason. Change one and that has to be measured again.
 */
const DAY_RIVALS = [DAY.foe, DAY.red, DAY.green, 0x6204a0, 0x07545b, 0x99036a, 0x6c5101, 0x0c339b, 0x623a5f],
  NIGHT_RIVALS = [
    NIGHT.foe,
    NIGHT.red,
    NIGHT.green,
    0xc796ff,
    0x31bdb7,
    0xff7cc8,
    0xbeab38,
    0x53b2f5,
    0xc7a1c0,
  ];

/** The colors in use now. Changed in place by `paint`, so read them when drawing, not when a file loads. */
export const COLOR = { ...DAY };
export const RIVALS = [...DAY_RIVALS];
export let dark = false;

export function paint(night: boolean) {
  dark = night;
  Object.assign(COLOR, night ? NIGHT : DAY);
  paintPeople(night);
}
/** Only people, for when it gets dark on a map painted for the day: dark bodies would be lost in it. */
export function paintPeople(night: boolean) {
  const { you, foe, red, green, band } = night ? NIGHT : DAY;
  Object.assign(COLOR, { you, foe, red, green, band });
  RIVALS.splice(0, RIVALS.length, ...(night ? NIGHT_RIVALS : DAY_RIVALS));
}
