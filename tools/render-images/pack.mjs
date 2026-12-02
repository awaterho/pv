// Writes the standalone render-images folder to dist-render-images/: the
// script, its package.json, README and Slurm job file, plus the built pv
// bundle. Run through npm run pack:render-images, which builds pv first.
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const out = join(root, 'dist-render-images');
const bundle = join(root, 'dist/pv.iife.js');

if (!existsSync(bundle)) {
  console.error(`${bundle} is missing, run npm run build first`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const f of ['render-images.mjs', 'render-images.sbatch', 'package.json', 'README.md']) {
  copyFileSync(join(here, f), join(out, f));
}
copyFileSync(bundle, join(out, 'pv.iife.js'));
console.log(`wrote ${out}`);
