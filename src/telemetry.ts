import * as Sentry from '@sentry/browser';

/**
 * What the page tells Sentry: crashes, how long things take, how smoothly it runs, and what players write in. Only when
 * built with VITE_SENTRY_DSN. Without it none of this is in the game at all.
 *
 * Nothing about who is playing is sent: no names, addresses, room codes or chat. main.ts loads this before anything
 * else, so a crash while starting is told too.
 */
const DSN: string | undefined = import.meta.env.VITE_SENTRY_DSN;
export const telling = !!DSN;

const share = (raw: string | undefined, usual: number) => {
  const n = Number(raw);
  return raw && n >= 0 && n <= 1 ? n : usual;
};
/** Crashes told in one visit. One that comes back every frame must not go on all day. */
const MOST = 25;
/** The part of each match that is timed, which is when it is profiled, in milliseconds. */
const SLICE = { after: 15_000, for: 10_000 };

if (DSN) {
  let crashes = 0;
  Sentry.init({
    dsn: DSN,
    environment: import.meta.env.VITE_SENTRY_ENVIRONMENT || import.meta.env.MODE,
    release: import.meta.env.VITE_RELEASE || undefined,
    tracesSampleRate: share(import.meta.env.VITE_SENTRY_TRACES, 1),
    // Profiling costs a little speed, so only some visits have it. Chrome and Edge only.
    profileSessionSampleRate: share(import.meta.env.VITE_SENTRY_PROFILES, 0.25),
    profileLifecycle: 'trace',
    propagateTraceparent: true,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.browserProfilingIntegration(),
      // Troubles the game gets over by itself, and what three.js says of shaders.
      Sentry.captureConsoleIntegration({ levels: ['error'] }),
    ],
    denyUrls: [/^(chrome|moz|safari(-web)?)-extension:/],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: { request: { allow: ['user-agent'] }, response: false },
      httpBodies: [],
      urlQueryParams: false,
    },
    beforeSend: e => (crashes++ < MOST ? e : null),
  });
}

type Facts = Record<string, string | number | boolean>;

/** Something that takes a while, such as connecting. Call `done` when it is over. */
export function timing(name: string, attributes: Facts = {}) {
  if (!telling) return { done: (_ok = true) => {}, trace: undefined };
  const span = Sentry.startInactiveSpan({ name, op: 'game', attributes, forceTransaction: true });
  return {
    done: (ok = true) => {
      if (!ok) span.setStatus({ code: 2, message: 'internal_error' });
      span.end();
    },
    /** For the server, so that what it does for this shows up as part of it. */
    trace: Sentry.getTraceData({ span }) as Record<string, string>,
  };
}

let slice = 0;
/** What is on now, for anything told from here on. */
export function playing(facts: { mode: string; map: string; online: boolean }) {
  if (!telling) return;
  Sentry.setTags(facts);
  clearTimeout(slice);
  if (facts.mode === 'menu') return;
  Sentry.metrics.count('match.started', 1, { attributes: facts });
  slice = window.setTimeout(() => {
    const t = timing('play', facts);
    window.setTimeout(() => t.done(), SLICE.for);
  }, SLICE.after);
}
export function finished(facts: Facts) {
  if (telling) Sentry.metrics.count('match.finished', 1, { attributes: facts });
}
/** What the game is drawn with. */
export function drawnBy(card: string, software: boolean) {
  if (telling) Sentry.setTags({ card, software });
}
/** How the match has been running, in milliseconds. What can't be measured here is left out. */
export function running(numbers: Record<string, number | undefined>, attributes: Facts) {
  if (!telling) return;
  for (const [name, n] of Object.entries(numbers))
    if (n !== undefined && n >= 0)
      Sentry.metrics.distribution(`play.${name}`, n, { unit: 'millisecond', attributes });
}

export const KINDS = ['problem', 'idea', 'other'] as const;
export type Kind = (typeof KINDS)[number];
/** Sends what a player wrote. Fails if it didn't get through. */
export async function sendFeedback(message: string, email: string, kind: Kind, state: Facts) {
  // Also keeps Sentry out of a build that isn't for it.
  if (!telling) throw new Error('Nowhere to send feedback');
  await Sentry.sendFeedback(
    { message, email: email || undefined, url: location.origin + location.pathname },
    { includeReplay: false, captureContext: { tags: { kind }, contexts: { game: state } } },
  );
}
