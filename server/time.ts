// Timers on Windows are only good to 15 ms, so there it keeps asking whenever something is due.
const exact = process.platform === 'win32';

/** Calls `turn` whenever it is next due. It says when that is, or Infinity when there is nothing to do. */
export function keepTime(turn: () => number) {
  const go = () => {
    const next = turn();
    if (next === Infinity) return void setTimeout(go, 20);
    if (exact) return void setImmediate(go);
    setTimeout(go, Math.max(0, Math.floor(next - performance.now())));
  };
  go();
}
