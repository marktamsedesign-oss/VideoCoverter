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

// Stand-in for the browser's sound output: a clock, and a record of what was scheduled when
const played = [];
const link = { connect() {} };
class FakeAudio {
	constructor() { this.t0 = performance.now(); this.destination = link; }
	get currentTime() { return (performance.now() - this.t0) / 1000; }
	createChannelSplitter() { return { ...link }; }
	createChannelMerger() { return { ...link }; }
	createGain() { return { ...link, gain: { value: 1 } }; }
	createBuffer(n, length, rate) { const c = Array.from({ length: n }, () => new Float32Array(length)); return { length, duration: length / rate, getChannelData: i => c[i] }; }
	createBufferSource() {
		const node = { ...link, start: (at) => { node.at = at; node.until = at + node.buffer.duration; played.push(node); }, stop: (at) => { node.until = Math.min(node.until, at ?? this.currentTime); } };
		return node;
	}
	async close() { this.closed = true; }
}
globalThis.AudioContext = FakeAudio;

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

await choose('h264_aac_mono.mkv');
check('effect strength hidden at first', $('effect').hidden);
await set(radio('sound', 'wide'), true);
await set($('strength'), 80);
check('effect strength shown', !$('effect').hidden && $('strength-out').textContent === '80%');
$('listen').click();
let last = -1;
await wait(() => { const same = played.length > 20 && played.length === last; last = played.length; return same; }, 'sample playing');
const difference = (list) => { let d = 0; let n = 0; for (const p of list) { const [l, r] = [p.buffer.getChannelData(0), p.buffer.getChannelData(1)]; for (let i = 0; i < l.length; i++) { d += (l[i] - r[i]) ** 2; n++; } } return Math.sqrt(d / n); };
const wideCount = played.length;
await new Promise(r => setTimeout(r, 700));
radio('sound', 'stereo').checked = true;
radio('sound', 'stereo').dispatchEvent(new window.Event('change', { bubbles: true }));
await new Promise(r => setTimeout(r, 700));
const before = played.slice(0, wideCount).filter(p => p.until > p.at);
const after = played.slice(wideCount);
check('sample has the effect, then plain stereo after switching', difference(before) > 0.005 && difference(after) < 1e-6, `${difference(before).toFixed(4)} then ${difference(after).toFixed(4)}`);
const heard = [...before, ...after].sort((x, y) => x.at - y.at);
let gap = 0;
for (let i = 1; i < heard.length; i++) gap = Math.max(gap, Math.abs(heard[i].at - heard[i - 1].until));
check('switching leaves no gap or overlap', gap < 0.03, `${(gap * 1000).toFixed(1)} ms`);
$('listen').click();
check('sample stops', $('listen').textContent === 'Listen to a sample');
await set(radio('sound', 'wide'), true);
$('convert').click();
await wait(() => !$('done').hidden || !$('failed').hidden, 'convert wide');
check('converts with the effect', $('done-facts').textContent.includes('surround effect at 80%'), $('done-facts').textContent);
$('again').click();
await set(radio('sound', 'stereo'), true);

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
