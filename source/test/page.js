// Clicks through the real page code in a simulated page (jsdom): open, set, convert, stop, errors.
// It checks behavior, not looks, and saves to memory because Node has no browser storage.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { JSDOM } from 'jsdom';
import { registerMediabunnyServer } from '@mediabunny/server';
registerMediabunnyServer();
const [dir, outDir] = process.argv.slice(2);
const { window } = new JSDOM(readFileSync(new URL('../src/index.html', import.meta.url), 'utf8').replace(/<script[^>]*><\/script>/, ''), { url: 'https://example.test/' });
for (const k of ['document', 'addEventListener', 'Option']) globalThis[k] = k === 'addEventListener' ? window.addEventListener.bind(window) : window[k];
globalThis.window = globalThis; globalThis.scrollTo = () => {};
Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Mozilla/5.0 Chrome/140', maxTouchPoints: 0, platform: 'Linux' }, configurable: true });
window.HTMLMediaElement.prototype.load = () => {};
let lastBlob;
URL.createObjectURL = (b) => { lastBlob = b; return 'blob:test'; };
await import('../src/app.js');

const $ = id => window.document.getElementById(id);
const wait = async (test, what) => {
	for (let i = 0; i < 600; i++) { if (test()) return; await new Promise(r => setTimeout(r, 50)); }
	throw new Error(`Timed out: ${what}`);
};
let failures = 0;
const check = (name, ok, detail = '') => { if (!ok) failures++; console.log(ok ? 'ok  ' : 'FAIL', name, detail); };
const list = id => [...$(id).children].map(x => x.textContent);
const choose = async (name) => {
	const f = new File([readFileSync(`${dir}/${name}`)], name);
	Object.defineProperty($('file'), 'files', { value: [f], configurable: true });
	$('file').dispatchEvent(new window.Event('change', { bubbles: true }));
	await new Promise(r => setTimeout(r, 20));
	await wait(() => !$('setup').hidden || !$('pick-error').hidden, name);
};
const set = async (el, value) => {
	if (value === true) el.checked = true; else el.value = value;
	el.dispatchEvent(new window.Event('input', { bubbles: true }));
	await new Promise(r => setTimeout(r, 300));
};
const radio = (n, v) => window.document.querySelector(`[name=${n}][value=${v}]`);

await choose('h264_aac_mono.mkv');
console.log('facts:', $('file-facts').textContent);
check('safe picture hides the choice', !$('picture-ok').hidden && $('picture-options').hidden);
await set($('left'), 50);
check('slider shows its value', $('left-out').textContent === '50%');
$('convert').click();
await wait(() => !$('done').hidden || !$('failed').hidden, 'convert');
check('finished', !$('done').hidden && $('done-title').textContent === 'Your MP4 is ready', $('done-facts').textContent + ' ' + list('done-notices'));
check('file name', $('save').download === 'h264_aac_mono.mp4');
writeFileSync(`${outDir}/page.mp4`, Buffer.from(await lastBlob.arrayBuffer()));
check('MP4 has two channels', execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=channels', '-of', 'csv=p=0', `${outDir}/page.mp4`]).toString().trim() === '2');
$('again').click();
check('back to the start', !$('pick').hidden && $('done').hidden);

await choose('h265_ac3_51.mkv');
console.log('facts:', $('file-facts').textContent, list('notices'));
check('H.265 warning', list('notices').some(t => t.includes('H.265')));
await set(radio('picture', 'tv'), true);
$('convert').click();
await wait(() => !$('working').hidden, 'working');
$('cancel').click();
await wait(() => $('working').hidden, 'stop');
check('stop returns to the settings', !$('setup').hidden && $('done').hidden && $('failed').hidden);
$('convert').click();
await wait(() => !$('done').hidden || !$('failed').hidden, 'convert after stop');
check('converts after stopping', !$('done').hidden, $('done-facts').textContent);

await choose('h264_two_audio_subs.mkv');
check('two tracks listed', $('track').options.length === 3 && !$('track-row').hidden, [...$('track').options].map(o => o.textContent).join(' / '));
check('subtitle warning', list('notices').some(t => t.includes('subtitle')));
await choose('vp9_vorbis.mkv');
check('VP9 starts on TV safe', radio('picture', 'tv').checked);
await choose('xvid_mp3.mkv');
check('Xvid refused clearly', $('convert').disabled && $('cannot').textContent.includes('Xvid'), $('cannot').textContent);
await choose('h264_no_sound.mkv');
check('silent video', $('sound-card').hidden && list('notices').some(t => t.includes('no sound')) && !$('convert').disabled);
writeFileSync(`${dir}/junk.mkv`, 'not a video');
await choose('junk.mkv');
check('junk refused', !$('pick-error').hidden && $('setup').hidden, $('pick-error').textContent);
console.log(failures ? `${failures} failed` : 'All page checks passed');
process.exit(failures ? 1 : 0);
