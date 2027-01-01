import type { Ev, World } from './sim/world';

/** What a newcomer does, in order. Each is done by doing it, in the practice range. */
export const STEPS = ['move', 'slide', 'climb', 'shoot', 'forge', 'dig', 'wall', 'heal', 'finish'] as const;
export type Step = (typeof STEPS)[number];

/** How much of something finishes a step, when once isn't enough. */
const NEED: Partial<Record<Step, number>> = { move: 8, shoot: 3, dig: 5, heal: 55 };
/** Lead to have at the start of a step, so nobody gets stuck. */
const LEAD: Partial<Record<Step, number>> = { forge: 120, dig: 60, wall: 80, heal: 90, finish: 80 };

export class Lesson {
  private at = 0;
  private done = 0;
  private from: { x: number; z: number } | null = null;

  constructor(private w: World) {
    const me = w.players[0];
    // Lead runs down like in a match: that is what there is to learn.
    me.infiniteLead = false;
    me.lead = 100;
    w.mends = false;
  }
  get step(): Step | null {
    return STEPS[this.at] ?? null;
  }
  get number() {
    return this.at + 1;
  }
  /** How far along this step is, from 0 to 1. */
  get part() {
    return this.step ? Math.min(1, this.done / (NEED[this.step] ?? 1)) : 1;
  }
  /** Call after every tick. True when a step has just been finished. */
  watch(events: Ev[]) {
    const { step } = this;
    if (!step) return false;
    const me = this.w.players[0];
    if (step === 'move') {
      if (this.from) this.done += Math.hypot(me.pos.x - this.from.x, me.pos.z - this.from.z);
      this.from = { x: me.pos.x, z: me.pos.z };
    }
    if (step === 'heal') this.done = me.hp - 40;
    for (const e of events)
      if (
        (step === 'slide' && e.t === 'slide' && !e.p) ||
        (step === 'climb' && e.t === 'mantle' && !e.p) ||
        (step === 'shoot' && e.t === 'hit' && !e.from) ||
        (step === 'forge' && e.t === 'forged' && !e.p) ||
        (step === 'dig' && e.t === 'dig' && !e.p) ||
        (step === 'wall' && e.t === 'wall' && !e.p) ||
        (step === 'finish' && e.t === 'death' && e.p === 1)
      )
        this.done++;
    if (this.part < 1) return false;
    this.next();
    return true;
  }
  /** Goes on to the next step, finished or not. */
  next() {
    this.at++;
    this.done = 0;
    const { step } = this,
      me = this.w.players[0];
    if (!step) {
      me.infiniteLead = true;
      this.w.mends = true;
      return;
    }
    me.lead = Math.max(me.lead, LEAD[step] ?? 0);
    if (step === 'heal') me.hp = 40;
  }
}
