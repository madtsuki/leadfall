import { context, propagation, type Span, SpanStatusCode, trace } from '@opentelemetry/api';
import * as Sentry from '@sentry/node';
import type { Watch } from './config';
import type { Log } from './log';

/**
 * What the server tells Sentry: errors, its log, how long things take, how busy it is, and where its time goes. Spans are
 * made with OpenTelemetry. Until `startTelemetry` has been called, everything here does nothing.
 *
 * Nothing about who is playing is sent: no addresses, names, room codes or chat.
 */

/** The main thread is profiled for a slice of each minute that somebody is on. The profiler can't see other threads. */
const PROFILE = { every: 60_000, for: 10_000 };

export async function startTelemetry(w: Watch | null, busy: () => boolean) {
  if (!w) return;
  const integrations: ReturnType<typeof Sentry.getDefaultIntegrations> = [
    Sentry.httpIntegration({
      // Asked for all day by hosts, or only files out of memory.
      ignoreIncomingRequests: path => /^\/(health|assets\/|report)/.test(path),
    }),
    Sentry.nodeRuntimeMetricsIntegration(),
  ];
  let profiles = w.profiles;
  if (profiles > 0)
    try {
      // Made for each kind of machine, so it may be missing on this one.
      const { nodeProfilingIntegration } = await import('@sentry/profiling-node');
      integrations.push(nodeProfilingIntegration());
    } catch {
      profiles = 0;
    }
  Sentry.init({
    dsn: w.dsn,
    environment: w.environment,
    release: w.release || undefined,
    enableOpenTelemetrySetup: true,
    // Only for frameworks and databases, which there are none of.
    enableRuntimeChannelInjection: false,
    tracesSampleRate: w.traces,
    profileSessionSampleRate: profiles,
    profileLifecycle: 'manual',
    integrations: usual => [
      // One player's bad luck is logged by the server itself, which carries on.
      ...usual.filter(
        i =>
          !['OnUncaughtException', 'OnUnhandledRejection'].includes(i.name) &&
          !integrations.some(own => own.name === i.name),
      ),
      ...integrations,
    ],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      hostName: false,
      stackFrameVariables: false,
    },
  });
  if (profiles > 0)
    setInterval(() => {
      if (!busy()) return;
      Sentry.profiler.startProfiler();
      setTimeout(() => Sentry.profiler.stopProfiler(), PROFILE.for).unref();
    }, PROFILE.every).unref();
}
/** Sends what is still waiting. Takes two seconds at most. */
export const endTelemetry = () => Sentry.close(2000);

/** Passes the log on as well: errors as errors, and the rest, but for `debug`, as it is. */
export function watched(log: Log): Log {
  return {
    debug: log.debug,
    info: (message, details) => {
      log.info(message, details);
      Sentry.logger.info(message, { ...details });
    },
    warn: (message, details) => {
      log.warn(message, details);
      Sentry.logger.warn(message, { ...details });
    },
    error: (message, details) => {
      log.error(message, details);
      const { error, ...rest } = (details ?? {}) as { error?: unknown };
      const about = { tags: { event: message }, extra: rest };
      if (error instanceof Error) Sentry.captureException(error, about);
      else Sentry.captureMessage(message, { ...about, level: 'error' });
    },
  };
}

type Facts = Record<string, string | number | boolean>;
export const count = (name: string, attributes?: Facts) => Sentry.metrics.count(name, 1, { attributes });
export const gauge = (name: string, value: number) => Sentry.metrics.gauge(name, value);
export const took = (name: string, ms: number, attributes?: Facts) =>
  Sentry.metrics.distribution(name, ms, { unit: 'millisecond', attributes });

const tracer = trace.getTracer('leadfall');
/** Times something, and whatever it sets off. */
export function timed<T>(name: string, attributes: Facts, work: () => Promise<T>): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span: Span) => {
    try {
      return await work();
    } catch (e) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw e;
    } finally {
      span.end();
    }
  });
}
/** Handles something a page asked for as part of the trace the page began, if it sent one that makes sense. */
export function asPartOf(from: unknown, name: string, work: () => void) {
  const carrier: Record<string, string> = {};
  if (from && typeof from === 'object')
    for (const k of ['sentry-trace', 'baggage']) {
      const v = (from as Record<string, unknown>)[k];
      if (typeof v === 'string' && v.length < 1000) carrier[k] = v;
    }
  context.with(propagation.extract(context.active(), carrier), () =>
    tracer.startActiveSpan(name, span => {
      try {
        work();
      } finally {
        span.end();
      }
    }),
  );
}
