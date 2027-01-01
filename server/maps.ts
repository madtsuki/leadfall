import { Worker } from 'node:worker_threads';
import type { MapMaker, Plan } from './rooms';

/** Builds maps on a thread of their own. It starts with the first map, and again with the next one if it ever stops. */
export function mapThread(): MapMaker {
  let jobs = 0,
    mapper: Worker | null = null;
  const waiting = new Map<number, { ok: (p: Plan) => void; no: (e: Error) => void }>();
  const thread = () => {
    if (mapper) return mapper;
    const w = new Worker(new URL(/* @vite-ignore */ './mapper.js', import.meta.url));
    const fail = (e: Error) => {
      // An old one stopping says nothing about what the new one was asked.
      if (mapper !== w) return;
      mapper = null;
      for (const j of waiting.values()) j.no(e);
      waiting.clear();
    };
    w.on('message', (m: { id: number; error?: Error } & Partial<Plan>) => {
      const j = waiting.get(m.id);
      waiting.delete(m.id);
      if (!m.arena) return j?.no(m.error!);
      j?.ok({ arena: m.arena, grid: m.grid! });
    });
    w.on('error', fail);
    w.on('exit', () => fail(new Error('map thread stopped')));
    return (mapper = w);
  };
  return (seed, players, teams) =>
    new Promise((ok, no) => {
      const id = ++jobs;
      waiting.set(id, { ok, no });
      thread().postMessage({ id, seed, players, teams });
    });
}
