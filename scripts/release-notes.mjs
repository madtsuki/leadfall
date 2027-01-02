// Prints the notes of one version for its GitHub release: its section of CHANGELOG.md, as changesets wrote it.
//   node scripts/release-notes.mjs 0.2.0
import { readFileSync } from 'node:fs';

const REPO = 'https://github.com/madtsuki/leadfall';
// Changesets thanks the author of every entry. That stays for outside contributors, and is noise for these.
const MAINTAINERS = ['dillonstreator'];

const version = process.argv[2]?.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? '')) {
  console.error('usage: node scripts/release-notes.mjs <version>   (e.g. 0.2.0)');
  process.exit(2);
}

const lines = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').split(/\r?\n/),
  start = lines.findIndex(l => l.trim() === `## ${version}`);
if (start < 0) {
  console.error(`CHANGELOG.md has no section for ${version}`);
  process.exit(1);
}
const next = lines.findIndex((l, i) => i > start && l.startsWith('## '));
const notes = lines
  .slice(start + 1, next < 0 ? lines.length : next)
  .join('\n')
  .trim()
  .replace(/ Thanks \[@([^\]]+)\]\([^)]*\)! -/g, (all, who) =>
    MAINTAINERS.includes(who.toLowerCase()) ? '' : all,
  );

console.log(`${notes}

---

\`leadfall-web.zip\` is the built game, ready for itch.io or any static host. Full history: [CHANGELOG.md](${REPO}/blob/v${version}/CHANGELOG.md).`);
