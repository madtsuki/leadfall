import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};
const SQUEEZE = /^(text\/|image\/svg)/;

/** Sent with every file. The game may be shown inside another site's frame, as game portals do. */
export const HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  // Lets Chrome and Edge say where the page's time goes, for Sentry.
  'document-policy': 'js-profiling',
  'permissions-policy': 'camera=(), geolocation=(), payment=(), usb=()',
  // blob: in scripts is the voice chat's audio thread, unsafe-inline is for widths and colors set in the page.
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' ws: wss: https:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; '),
};

interface Ready {
  type: string;
  tag: string;
  plain: Buffer;
  gz?: Buffer;
  br?: Buffer;
}

/** Serves one folder from memory. Text is compressed once, the first time it is asked for. */
export function files(folder: string) {
  const root = resolve(folder),
    kept = new Map<string, { at: number; file: Promise<Ready> }>();
  const ready = async (file: string): Promise<Ready> => {
    let plain = readFileSync(file);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    // Tells the page that the match server is right here, so it may be told of crashes.
    if (type.startsWith('text/html'))
      plain = Buffer.from(
        String(plain).replace('<head>', '<head>\n    <meta name="match-server" content="here" />'),
      );
    const out: Ready = { type, plain, tag: `"${createHash('sha1').update(plain).digest('base64url')}"` };
    if (SQUEEZE.test(type) && plain.length > 800)
      [out.br, out.gz] = await Promise.all([
        promisify(brotliCompress)(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        promisify(gzip)(plain, { level: 9 }),
      ]);
    return out;
  };
  const find = (path: string) => {
    const file = join(root, path.endsWith('/') ? `${path}index.html` : path);
    if (!file.startsWith(root + sep)) return null;
    let at: number;
    try {
      const s = statSync(file);
      if (!s.isFile()) return null;
      at = s.mtimeMs;
    } catch {
      return null;
    }
    let k = kept.get(file);
    if (k?.at !== at) kept.set(file, (k = { at, file: ready(file) }));
    return k!.file;
  };
  // Compressing takes a second or two. Better now than while the first player waits.
  void find('/')?.then(page => {
    for (const [, path] of String(page.plain).matchAll(/(?:src|href)="\.(\/assets\/[^"]+)"/g))
      void find(path)?.catch(() => {});
  });

  return async (path: string, req: IncomingMessage, res: ServerResponse) => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.statusCode = 405;
      return res.end();
    }
    const f = await find(path);
    if (!f) {
      res.statusCode = 404;
      return res.end('Not found');
    }
    res.setHeader('content-type', f.type);
    res.setHeader('etag', f.tag);
    res.setHeader('vary', 'accept-encoding');
    // Files in assets have their contents in their name. The rest are asked about each time.
    res.setHeader(
      'cache-control',
      path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    );
    if (req.headers['if-none-match'] === f.tag) {
      res.statusCode = 304;
      return res.end();
    }
    const takes = String(req.headers['accept-encoding'] ?? ''),
      how = f.br && /\bbr\b/.test(takes) ? 'br' : f.gz && /\bgzip\b/.test(takes) ? 'gzip' : '';
    if (how) res.setHeader('content-encoding', how);
    const body = how === 'br' ? f.br! : how === 'gzip' ? f.gz! : f.plain;
    res.setHeader('content-length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  };
}
