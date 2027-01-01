import { parentPort } from 'node:worker_threads';
import { navFor } from '../src/ai/nav';
import { isDeep } from '../src/sim/arena';
import { MAPS } from '../src/sim/maps';
import { Pit, type ToPit } from './pit';
import { keepTime } from './time';

/** One thread's worth of matches. */
const pit = new Pit(
  m => parentPort!.postMessage(m),
  () => performance.now(),
);
// Worked out before the first match, so none of them has to wait for it.
// Floors that break are worked out as they change.
for (const a of Object.values(MAPS)) if (!isDeep(a)) navFor(a);
parentPort!.on('message', (m: ToPit) => pit.hear(m));
keepTime(() => pit.run());
