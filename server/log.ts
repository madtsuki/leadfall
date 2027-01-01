/** From the most to the least said. */
export const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
export type Level = (typeof LEVELS)[number];
/** What happened in a few fixed words, so it can be searched for, and the details beside it. */
export type Log = Record<Level, (message: string, details?: object) => void>;

/**
 * The server's log: one line of JSON for each event, to standard output. Where it goes from there, and how long it is
 * kept, is up to whatever runs the server. Errors given as details are written out with their stack.
 */
export function makeLog(
  least: Level,
  write: (line: string) => void = line => process.stdout.write(`${line}\n`),
): Log {
  const at = (level: Level) => (message: string, details?: object) => {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(least)) return;
    write(JSON.stringify({ time: new Date().toISOString(), level, message, ...details }, spelled));
  };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
const spelled = (_: string, v: unknown) => (v instanceof Error ? (v.stack ?? String(v)) : v);
