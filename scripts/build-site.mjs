// Production build: bundles + minifies the app into _site/ for deployment.
import { build } from 'esbuild';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const out = '_site';
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/js`, { recursive: true });
await mkdir(`${out}/css`, { recursive: true });

await build({
  entryPoints: ['js/app.js'], outfile: `${out}/js/app.js`, bundle: true, format: 'esm', minify: true,
  target: ['es2020'], legalComments: 'none', charset: 'utf8', logLevel: 'warning',
});
await build({
  entryPoints: ['css/style.css'], outfile: `${out}/css/style.css`, minify: true, legalComments: 'none', charset: 'utf8', logLevel: 'warning',
});
for (const f of ['manifest.webmanifest', 'assets', 'data', 'vendor']) await cp(f, `${out}/${f}`, { recursive: true });

const html = (await readFile('index.html', 'utf8')).replace(/<!--[\s\S]*?-->/g, '').replace(/\n\s*\n/g, '\n');
await writeFile(`${out}/index.html`, html);

// Version the service worker by content so every deploy refreshes caches.
const hash = createHash('sha256');
for (const f of ['js/app.js', 'css/style.css', 'index.html', 'data/bank.json']) hash.update(await readFile(`${out}/${f}`));
const sw = (await readFile('sw.js', 'utf8')).replace(/const VERSION = '[^']*'/, `const VERSION = 'longshot-${hash.digest('hex').slice(0, 10)}'`);
const swOut = await build({ stdin: { contents: sw, loader: 'js' }, write: false, minify: true, legalComments: 'none' });
await writeFile(`${out}/sw.js`, swOut.outputFiles[0].text);
console.log('Built _site/');
