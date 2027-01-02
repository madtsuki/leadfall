import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { ConfigError, readConfig } from '../server/config';
import { files } from '../server/files';
import { meter, placeOf, readReport } from '../server/guard';
import { makeLog } from '../server/log';
import { Tally } from '../server/tally';
import { asPartOf, timed } from '../server/telemetry';

describe('settings', () => {
  test('left out or empty, each has a default', () => {
    const c = readConfig({ PORT: '', MAX_ROOMS: ' ' });
    expect(c).toMatchObject({
      port: 8787,
      staticDir: 'dist',
      logLevel: 'info',
      trustProxy: 'auto',
      udp: null,
    });
    expect(c).toMatchObject({ maxPerIp: 240, rooms: { max: 500, perIp: 8 }, drainSeconds: 600 });
    expect(c.allowedOrigins).toEqual([]);
    expect(c.matchThreads).toBeGreaterThan(0);
  });
  test('are read from the environment', () => {
    const c = readConfig({
      PORT: '9000',
      LOG_LEVEL: 'debug',
      TRUST_PROXY: '1',
      ALLOWED_ORIGINS: 'https://a.example/, https://B.example',
      UDP_PORT: '40000',
      UDP_IP: '203.0.113.9',
    });
    expect(c).toMatchObject({ port: 9000, logLevel: 'debug', trustProxy: 'always' });
    expect(c.allowedOrigins).toEqual(['https://a.example', 'https://b.example']);
    expect(c.udp).toEqual({ port: 40000, ip: '203.0.113.9' });
  });
  test('matches finish just inside the time the host allows, unless told otherwise', () => {
    const host = { RAILWAY_DEPLOYMENT_DRAINING_SECONDS: '120' };
    expect(readConfig(host).drainSeconds).toBe(117);
    expect(readConfig({ ...host, DRAIN_SECONDS: '0' }).drainSeconds).toBe(0);
  });
  test('Sentry is off without a DSN, and is told which version and place this is', () => {
    expect(readConfig({ SENTRY_TRACES: '0.5' }).sentry).toBe(null);
    const SENTRY_DSN = 'https://key@o1.ingest.sentry.io/2';
    expect(readConfig({ SENTRY_DSN }).sentry).toEqual({
      dsn: SENTRY_DSN,
      environment: 'production',
      release: '',
      traces: 1,
      profiles: 1,
    });
    const host = { RAILWAY_ENVIRONMENT_NAME: 'staging', RAILWAY_GIT_COMMIT_SHA: 'abc' };
    expect(readConfig({ SENTRY_DSN, SENTRY_PROFILES: '0', ...host }).sentry).toMatchObject({
      environment: 'staging',
      release: 'abc',
      profiles: 0,
    });
  });
  test('that make no sense are all named at once', () => {
    const bad = {
      PORT: '99999',
      MAX_ROOMS: '-1',
      MATCH_THREADS: '1.5',
      TRUST_PROXY: 'toString',
      LOG_LEVEL: 'loud',
      ALLOWED_ORIGINS: 'example.com',
      UDP_IP: 'my-host',
      SENTRY_DSN: 'sentry.io/2',
      SENTRY_TRACES: '2',
    };
    let e: unknown;
    try {
      readConfig(bad);
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(ConfigError);
    const { problems } = e as ConfigError;
    expect(problems.length).toBe(Object.keys(bad).length);
    for (const name of Object.keys(bad)) expect(problems.some(p => p.startsWith(name))).toBe(true);
  });
});

test('the log is a line of JSON for each event, from the level asked for', () => {
  const lines: string[] = [],
    log = makeLog('warn', l => lines.push(l));
  log.info('ready');
  log.error('crash', { error: new Error('a\nb'), match: 3 });
  expect(lines.length).toBe(1);
  expect(lines[0]).not.toContain('\n');
  const said = JSON.parse(lines[0]);
  expect(said).toMatchObject({ level: 'error', message: 'crash', match: 3 });
  expect(said.error).toContain('Error: a\nb');
  expect(Date.parse(said.time)).not.toBeNaN();
});

test('with Sentry off, what is timed is still done, once, whatever a page sends along', async () => {
  let done = 0;
  for (const from of [undefined, null, 'x', { baggage: 5 }, { 'sentry-trace': 'nonsense' }])
    asPartOf(from, 'job', () => done++);
  expect(done).toBe(5);
  expect(await timed('job', {}, async () => 7)).toBe(7);
  await expect(timed('job', {}, () => Promise.reject(new Error('no')))).rejects.toThrow('no');
});

test('a tally forgets what is back at none', () => {
  const t = new Tally();
  t.add('a');
  t.add('a');
  t.drop('a');
  expect([t.of('a'), t.of('b')]).toEqual([1, 0]);
  t.drop('a');
  t.drop('a');
  expect(t.of('a')).toBe(0);
});

describe('who a connection is from', () => {
  test('a forwarded address counts only when a proxy passed it on', () => {
    expect(placeOf('203.0.113.9', '1.2.3.4', 'auto')).toBe('203.0.113.9');
    expect(placeOf('::ffff:100.64.0.2', '9.9.9.9, 1.2.3.4', 'auto')).toBe('1.2.3.4');
    expect(placeOf('10.0.0.1', 'nonsense', 'auto')).toBe('10.0.0.1');
    expect(placeOf('10.0.0.1', '1.2.3.4', 'never')).toBe('10.0.0.1');
    expect(placeOf('203.0.113.9', '1.2.3.4', 'always')).toBe('1.2.3.4');
  });
  test('one home on IPv6 is one place', () => {
    const a = placeOf('2001:db8:1:2:aaaa::1', '', 'auto');
    expect(placeOf('2001:0db8:1:2::9', '', 'auto')).toBe(a);
    expect(placeOf('2001:db8:1:3::1', '', 'auto')).not.toBe(a);
  });
});

test('an allowance runs out and refills', () => {
  const ok = meter(0.001, 3);
  expect([ok(), ok(), ok(), ok()]).toEqual([true, true, true, false]);
});

test('crash reports are cut to size, and nothing else is taken', () => {
  expect(readReport('{')).toBe(null);
  expect(readReport('{"error":5}')).toBe(null);
  const r = readReport(JSON.stringify({ error: `x\u0007${'y'.repeat(9000)}`, name: 'Ada', doing: 'ffa' }))!;
  expect(r.error.length).toBe(1500);
  expect(r.error.startsWith('x y')).toBe(true);
  expect(r).not.toHaveProperty('name');
});

describe('the game files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'leadfall-'));
  const server = createServer((req, res) => void serve(decodeURIComponent(req.url!), req, res));
  let serve: ReturnType<typeof files>, url: string;
  beforeAll(async () => {
    mkdirSync(join(dir, 'site/assets'), { recursive: true });
    writeFileSync(join(dir, 'secret.txt'), 'no');
    writeFileSync(join(dir, 'site/index.html'), '<!doctype html><html><head></head></html>');
    writeFileSync(join(dir, 'site/assets/a.js'), 'let word = 1;\n'.repeat(500));
    serve = files(join(dir, 'site'));
    await new Promise<void>(ok => server.listen(0, ok));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true });
  });
  test('are compressed, kept and guarded', async () => {
    const js = await fetch(`${url}/assets/a.js`, { headers: { 'accept-encoding': 'br' } });
    expect(js.headers.get('content-encoding')).toBe('br');
    expect(Number(js.headers.get('content-length'))).toBeLessThan(200);
    expect(await js.text()).toBe('let word = 1;\n'.repeat(500));
    expect(js.headers.get('cache-control')).toContain('immutable');
    const page = await fetch(`${url}/`);
    expect(page.headers.get('cache-control')).toBe('no-cache');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    expect(page.headers.get('document-policy')).toBe('js-profiling');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await page.text()).toContain('match-server');
    const again = await fetch(`${url}/`, { headers: { 'if-none-match': page.headers.get('etag')! } });
    expect(again.status).toBe(304);
    for (const bad of ['/%2e%2e%2fsecret.txt', '/nothing', '/assets', '/%00'])
      expect((await fetch(url + bad)).status).toBe(404);
    expect((await fetch(`${url}/`, { method: 'POST' })).status).toBe(405);
  });
});
