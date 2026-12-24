// Builds the static site into the folder above, which GitHub Pages serves.
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';

for (const f of readdirSync('..')) if (/^lib-.*\.js$/.test(f)) rmSync(`../${f}`);
mkdirSync('../licenses', { recursive: true });
await build({
	entryPoints: ['src/app.js', 'src/store-worker.js'],
	outdir: '..', bundle: true, splitting: true, format: 'esm', minify: true, legalComments: 'eof',
	target: ['chrome107', 'safari16.4', 'firefox121'], chunkNames: 'lib-[hash]', logLevel: 'warning',
	supported: { using: false },
});
for (const f of ['style.css', 'icon.svg']) cpSync(`src/${f}`, `../${f}`);
// Browsers keep files for a while, so the page asks for this exact build
const stamp = f => createHash('sha256').update(readFileSync(`../${f}`)).digest('hex').slice(0, 10);
writeFileSync('../index.html', readFileSync('src/index.html', 'utf8')
	.replace('src="app.js"', `src="app.js?v=${stamp('app.js')}"`)
	.replace('href="style.css"', `href="style.css?v=${stamp('style.css')}"`));
writeFileSync('../.nojekyll', '');

cpSync('node_modules/mediabunny/LICENSE', '../licenses/MPL-2.0.txt');
cpSync('node_modules/@mediabunny/ac3/licenses/ffmpeg/COPYING.LGPLv2.1', '../licenses/LGPL-2.1.txt');
cpSync('node_modules/@mediabunny/ac3/licenses/ffmpeg/LICENSE.md', '../licenses/FFmpeg-LICENSE.md');
const v = name => JSON.parse(readFileSync(`node_modules/${name}/package.json`)).version;
writeFileSync('../licenses.html', `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open-source software</title><link rel="stylesheet" href="style.css"></head><body><main class="doc">
<h1>Open-source software</h1>
<p>This page is built with the software below, unchanged. Source code is at the links.</p>
<ul>
<li><a href="https://github.com/Vanilagy/mediabunny">Mediabunny</a> ${v('mediabunny')} and its AC-3, DTS and AAC add-ons, under the <a href="licenses/MPL-2.0.txt">Mozilla Public License 2.0</a>.</li>
<li><a href="https://github.com/FFmpeg/FFmpeg">FFmpeg</a> sound decoders and encoder, inside those add-ons, under the <a href="licenses/LGPL-2.1.txt">LGPL 2.1 or later</a> (<a href="licenses/FFmpeg-LICENSE.md">FFmpeg's notice</a>). The add-ons' own pages give the exact FFmpeg version and build steps.</li>
</ul>
<p><a href="./">Back to the converter</a></p>
</main></body></html>
`);
