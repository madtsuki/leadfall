/** Emotes are for show: anything you do to play, and any hit you take, ends one. Online they are sent by place in this list. */
export const EMOTES = ['twerk', 'floss', 'disco', 'robot', 'cossack', 'chicken', 'jacks', 'pushups'] as const;
export type Emote = (typeof EMOTES)[number];
/** A player's `emote` is 0 for none, or one more than the place in the list. */
export const emoteOf = (n: number): Emote | null => EMOTES[n - 1] ?? null;
/** These keep you as low as a crouch, so what can be hit is about as tall as what is seen. */
export const isLow = (n: number) => emoteOf(n) === 'twerk' || emoteOf(n) === 'pushups';
