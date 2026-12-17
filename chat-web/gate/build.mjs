import { build } from 'vite';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = path.join(root, 'dist-paired');
await build({ root, mode: 'paired', envFile: false, build: { outDir, emptyOutDir: true } });
const names = ['index.html', 'moon.svg', 'art/illustrations.webp', 'art/panorama.webp'];
for (const file of readdirSync(path.join(outDir, 'assets'))) {
  if (/^index-[\w-]+\.(js|css)$/.test(file)) names.push('assets/' + file);
}
if (names.length !== 6) throw new Error('Unexpected paired build layout; check the static allowlist.');
const entries = names.map((name) => ({
  name,
  hash: createHash('sha256')
    .update(readFileSync(path.join(outDir, name)))
    .digest('hex'),
}));
writeFileSync(path.join(outDir, 'paired-files.json'), JSON.stringify(entries));
