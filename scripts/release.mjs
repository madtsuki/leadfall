// Packs the built game into release/leadfall-web.zip, with index.html at the top as game portals expect.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dist = resolve('dist'),
  zip = resolve('release/leadfall-web.zip');
mkdirSync('release', { recursive: true });
rmSync(zip, { force: true });
// The tar that ships with Windows and macOS writes zip files; Linux needs `zip` instead.
if (process.platform === 'linux') execFileSync('zip', ['-qr', zip, '.'], { cwd: dist });
else {
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32/tar.exe') : 'tar';
  execFileSync(tar, ['-a', '-cf', zip, ...readdirSync(dist)], { cwd: dist });
}
console.log(`Packed ${zip}`);
