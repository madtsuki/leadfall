import { describe, expect, it } from 'vitest';
import { Reader, Writer } from '../src/net/bits';
import { readUpload, writeUpload } from '../src/net/commands';
import { MOVE } from '../src/sim/config';
import { EMOTES, isLow } from '../src/sim/emotes';
import { emptyInput, type Ev, type Input, World } from '../src/sim/world';
import { danceAt } from '../src/render/dances';
import { Lab } from './netlab';

function live() {
  const w = new World(3);
  while (w.phase !== 'live') w.step([emptyInput(), emptyInput()]);
  w.events.length = 0;
  return w;
}
const act = (w: World, o: Partial<Input> = {}, steps = 1) => {
  const seen: Ev[] = [];
  for (let i = 0; i < steps; i++) {
    w.step([{ ...emptyInput(), yaw: w.players[0].yaw, ...o }, emptyInput()]);
    seen.push(...w.events.splice(0));
  }
  return seen;
};

describe('emotes', () => {
  it('goes on until you do anything else', () => {
    const w = live(),
      p = w.players[0];
    for (const end of [
      { mz: 1 },
      { jump: true },
      { crouch: true },
      { fire: true },
      { wall: true },
      { ads: true },
    ]) {
      act(w, {}, 120);
      act(w, { emote: 2 });
      act(w, {}, 60);
      expect(p.emote).toBe(2);
      act(w, end);
      expect(p.emote).toBe(0);
    }
  });
  it('stops when chosen again, and can go straight to another', () => {
    const w = live(),
      p = w.players[0];
    act(w, { emote: 1 });
    act(w, { emote: 4 });
    expect(p.emote).toBe(4);
    act(w, { emote: 4 });
    expect(p.emote).toBe(0);
  });
  it('never starts on the move', () => {
    const w = live();
    act(w, { emote: 1, mx: 1 });
    expect(w.players[0].emote).toBe(0);
  });
  it('is as low a target as it looks', () => {
    EMOTES.forEach((_, i) => {
      const w = live();
      act(w, { emote: i + 1 });
      act(w, {}, 10);
      expect(w.players[0].height).toBe(isLow(i + 1) ? MOVE.crouch : MOVE.stand);
    });
  });
  it('keeps hands, feet and hips above the floor and within reach', () => {
    for (const e of EMOTES)
      for (let t = 0; t < 20; t += 1 / 60) {
        const m = danceAt(e, t);
        for (const q of [m.pelvis, ...m.hands, ...m.feet]) {
          expect(q.every(Number.isFinite)).toBe(true);
          expect(q[1]).toBeGreaterThan(0.03);
          expect(Math.hypot(q[0], q[2])).toBeLessThan(1);
        }
      }
  });
  it('a message can only ask for one that exists', () => {
    for (const emote of [0, 1, EMOTES.length, 15]) {
      const w = new Writer();
      writeUpload(w, {
        match: 1,
        got: -1,
        mask: 0,
        commands: [{ seq: 5, life: 1, view: 0, input: { ...emptyInput(), melt: true, emote } }],
      });
      const got = readUpload(new Reader(w.done()), 4, 0).commands[0].input;
      expect(got.emote).toBe(emote <= EMOTES.length ? emote : 0);
      expect(got.melt).toBe(true);
    }
  });
  it('is seen by others online', () => {
    const lab = new Lab({
      rules: { rules: 'kills', players: 2, teams: 2 },
      people: [0, 1],
      weather: { delay: 40, jitter: 8, loss: 0.05, kind: 'udp' },
    });
    let told = false;
    lab.seats[0].drive = c => {
      const go = !told && c.world.phase === 'live';
      told ||= go;
      return { ...emptyInput(), yaw: c.world.players[0].yaw, emote: go ? 8 : 0 };
    };
    lab.seats[1].drive = c => ({ ...emptyInput(), yaw: c.world.players[0].yaw });
    lab.run(5);
    expect(lab.host.world.players[0].emote).toBe(8);
    expect(lab.seats[0].client.world.players[0].emote).toBe(8);
    const other = lab.seats[1].client.world.players[1];
    expect(other.hidden || other.emote === 8).toBe(true);
  });
});

describe('asking for more lead than there is', () => {
  it('says what was asked for and what it takes', () => {
    const w = live(),
      p = w.players[0];
    p.lead = 12;
    expect(act(w, { select: 'shotgun' })).toContainEqual({ t: 'denied', p: 0, what: 'shotgun', need: 60 });
    expect(act(w, { wall: true })).toContainEqual({ t: 'denied', p: 0, what: 'wall', need: 25 });
    p.owned.add('shotgun');
    p.weapon = 'shotgun';
    p.lead = 3;
    p.cooldown = 0;
    expect(act(w, { fire: true })).toContainEqual({ t: 'dry', p: 0, need: 4 });
  });
  it('tells a lack of room apart from a lack of lead', () => {
    const w = live(),
      [p, q] = w.players;
    p.lead = 100;
    // Somebody stands where it would go.
    q.pos = { x: p.pos.x - Math.sin(p.yaw) * 1.3, y: p.pos.y, z: p.pos.z - Math.cos(p.yaw) * 1.3 };
    expect(act(w, { wall: true })).toContainEqual({ t: 'denied', p: 0, what: 'wall', need: 0 });
  });
});
