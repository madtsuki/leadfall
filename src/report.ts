import { SERVER } from './net/online';
import { telling } from './telemetry';

/**
 * Tells the match server when the game breaks: what went wrong, the kind of match and the browser. Never who you are.
 * Only when that server is ours to tell: it was named when building, or it is what sent this page. Sentry is told
 * instead when the game is built for that.
 */
export function reportCrashes(doing: () => string) {
  const ours =
    import.meta.env.VITE_SERVER_URL || document.querySelector('meta[name="match-server"]') !== null;
  if (!ours || telling || import.meta.env.DEV) return;
  const told = new Set<string>();
  const tell = (e: unknown) => {
    const error = e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e);
    if (told.size >= 3 || told.has(error)) return;
    told.add(error);
    navigator.sendBeacon?.(
      `${SERVER.replace(/^ws/, 'http').replace(/\/+$/, '')}/report`,
      JSON.stringify({ error: error.slice(0, 1500), doing: doing(), browser: navigator.userAgent }),
    );
  };
  addEventListener('error', e => tell(e.error ?? e.message));
  addEventListener('unhandledrejection', e => tell(e.reason));
}
