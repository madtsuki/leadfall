import { parentPort } from 'node:worker_threads';
import { navGrid } from '../src/ai/nav';
import { generate } from '../src/sim/mapgen';

/** Builds maps on its own thread, so matches already running never pause for one. */
parentPort!.on('message', ({ id, seed, players, teams }) => {
  try {
    const arena = generate(seed, { players, teams });
    parentPort!.postMessage({ id, arena, grid: navGrid(arena) });
  } catch (e) {
    parentPort!.postMessage({ id, error: String(e) });
  }
});
