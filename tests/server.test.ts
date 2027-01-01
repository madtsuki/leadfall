import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { files } from '../server/files';
import { meter, placeOf, readReport } from '../server/guard';

describe('who a connection is from', () => {
  test('a forwarded address counts only when a proxy passed it on', () => {
    expect(placeOf('203.0.113.9', '1.2.3.4', undefined)).toBe('203.0.113.9');
    expect(placeOf('::ffff:100.64.0.2', '9.9.9.9, 1.2.3.4', undefined)).toBe('1.2.3.4');
    expect(placeOf('10.0.0.1', 'nonsense', undefined)).toBe('10.0.0.1');
    expect(placeOf('10.0.0.1', '1.2.3.4', '0')).toBe('10.0.0.1');
    expect(placeOf('203.0.113.9', '1.2.3.4', '1')).toBe('1.2.3.4');
  });
  test('one home on IPv6 is one place', () => {
    const a = placeOf('2001:db8:1:2:aaaa::1', '', undefined);
    expect(placeOf('2001:0db8:1:2::9', '', undefined)).toBe(a);
    expect(placeOf('2001:db8:1:3::1', '', undefined)).not.toBe(a);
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
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await page.text()).toContain('match-server');
    const again = await fetch(`${url}/`, { headers: { 'if-none-match': page.headers.get('etag')! } });
    expect(again.status).toBe(304);
    for (const bad of ['/%2e%2e%2fsecret.txt', '/nothing', '/assets', '/%00'])
      expect((await fetch(url + bad)).status).toBe(404);
    expect((await fetch(`${url}/`, { method: 'POST' })).status).toBe(405);
  });
});
