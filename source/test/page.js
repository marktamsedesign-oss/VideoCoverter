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
Object.defineProperty(globalThis, 'navigator', { writable: true, value: { userAgent: 'Mozilla/5.0 Chrome/140', maxTouchPoints: 0, platform: 'Linux' }, configurable: true });
window.HTMLMediaElement.prototype.load = () => {};
let lastBlob;
URL.createObjectURL = (b) => { lastBlob = b; return 'blob:test'; };
await import('../src/app.js');

// Stand-in for the browser's sound output: a clock, and a record of what was scheduled when
const played = [];
const link = { connect() {} };
class FakeAudio {
	constructor() { this.t0 = performance.now(); this.destination = link; this.sampleRate = 48000; }
	get currentTime() { return (performance.now() - this.t0) / 1000; }
	createAnalyser() { return { ...link, context: this, fftSize: 8192, frequencyBinCount: 4096, getFloatFrequencyData: a => a.fill(-60) }; }
	createGain() {
		const node = { ...link, gain: { value: 1, setValueAtTime() {}, linearRampToValueAtTime: (v, at) => { if (v === 0) node.silentFrom = at; else node.heardFrom = at; } } };
		return node;
	}
	createBuffer(n, length, rate) { const c = Array.from({ length: n }, () => new Float32Array(length)); return { length, duration: length / rate, getChannelData: i => c[i] }; }
	createBufferSource() {
		const node = { start: (at, offset = 0) => { node.at = at; node.until = at + node.buffer.duration - offset; played.push(node); }, stop: (at) => { node.until = Math.min(node.until, at ?? 0); }, connect: (o) => { node.output = o; } };
		return node;
	}
	async close() { this.closed = true; }
}
globalThis.requestAnimationFrame = f => setTimeout(f, 50);
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.devicePixelRatio = 1;
const pen = new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === 'createImageData' ? (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }) : () => {}), set: (t, k, v) => { t[k] = v; return true; } });
window.HTMLCanvasElement.prototype.getContext = () => pen;
window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, width: 360, height: 200 });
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
await wait(() => played.length > 20, 'sample playing');
const difference = (list) => { let d = 0; let n = 0; for (const p of list) { const [l, r] = [p.buffer.getChannelData(0), p.buffer.getChannelData(1)]; for (let i = 0; i < l.length; i++) { d += (l[i] - r[i]) ** 2; n++; } } return Math.sqrt(d / n); };
/** The left volume is at 50% here, so in plain stereo left is half of right. */
const leftHalf = l => Math.max(...l.map(p => { const [a, b] = [p.buffer.getChannelData(0), p.buffer.getChannelData(1)]; return Math.max(...a.map((v, i) => Math.abs(v * 2 - b[i]))); }));
await new Promise(r => setTimeout(r, 700));
await set(radio('sound', 'stereo'), true);
await new Promise(r => setTimeout(r, 900));
const voices = [...new Set(played.map(p => p.output))];
const [first, second] = voices.map(v => played.filter(p => p.output === v));
check('one change makes one switch', voices.length === 2, `${voices.length} runs`);
check('sample has the effect, then plain stereo', difference(first) > 0.005 && leftHalf(second) < 1e-6, `${difference(first).toFixed(4)} then ${leftHalf(second).toFixed(4)}`);
const gaps = list => Math.max(...list.slice(1).map((p, i) => Math.abs(p.at - (list[i].at + list[i].buffer.duration))));
check('no gaps inside', gaps(first) < 0.002 && gaps(second) < 0.002, `${(gaps(first) * 1000).toFixed(2)} and ${(gaps(second) * 1000).toFixed(2)} ms`);
check('old fades out exactly while new fades in', Math.abs(voices[0].silentFrom - voices[1].heardFrom) < 1e-6 && second[0].at <= voices[1].heardFrom && Math.max(...first.map(p => p.until)) >= voices[0].silentFrom - 0.025, '');
$('listen').click();
check('sample stops', $('listen').textContent === 'Listen to a sample');

check('no edits at first', $('edits').textContent === 'Find and remove noise' && $('tools').hidden);
$('editor').open = true;
$('editor').dispatchEvent(new window.Event('toggle'));
await wait(() => !$('tools').hidden || !$('check-error').hidden, 'sound check');
check('sound check shows findings', !$('tools').hidden && list('findings').length >= 3, list('findings').join(' | '));
$('spectrum').dispatchEvent(new window.MouseEvent('pointerdown', { clientX: 175 }));
check('graph can be read', /Hz: whole video/.test($('reading').textContent), $('reading').textContent);
$('spectrum').dispatchEvent(new window.MouseEvent('pointerdown', { clientX: 260 }));
$('cut-here').click();
check('cut from the graph', $('cuts').children.length === 1, list('cuts').join());
$('cuts').querySelector('button').click();
check('cut removed again', $('cuts').children.length === 0);
$('cut-from').value = 500; $('cut-to').value = 300; $('cut-add').click();
check('wrong range explained', !$('cut-error').hidden && $('cuts').children.length === 0, $('cut-error').textContent);
$('cut-from').value = 3000; $('cut-to').value = 3100; $('cut-add').click();
check('range cut by numbers', $('cut-error').hidden && $('cuts').children.length === 1 && $('edits').textContent === '1 change on', list('cuts').join());
let clip = null;
navigator.clipboard = { writeText: async (t) => { clip = t; } };
$('copy').click();
await wait(() => $('copied').textContent, 'copied');
check('report copied', clip?.startsWith('SOUND REPORT') && clip.includes('cuts 3000-3100 Hz') && !clip.includes('h264_aac') && $('copied').textContent.startsWith('Copied'), `${clip?.length} characters`);
navigator.clipboard = { writeText: async () => { throw new Error('blocked'); } };
$('copied').textContent = '';
$('copy').click();
await wait(() => $('copied').textContent, 'copy blocked');
check('copying blocked: text to select by hand', $('report-details').open && $('report').value.startsWith('SOUND REPORT') && $('copied').textContent.includes('Select All'), $('copied').textContent);
const fixes = [...$('findings').querySelectorAll('button')];
check('findings have buttons', fixes.length > 0, fixes.map(b => b.textContent).join(' / '));
fixes[0].click();
await new Promise(r => setTimeout(r, 200));
check('button applies the fix', $('findings').querySelector('button').disabled, $('findings').querySelector('button').textContent);
$('undo').click();
check('undo clears everything', $('cuts').children.length === 0 && !$('noise').checked);
$('noise').checked = true;
await set($('tone-3'), 4);
check('edits counted', $('edits').textContent === '2 changes on' && $('tone-3-out').textContent === '+4 dB' && !$('noise-row').hidden && !$('slower').hidden, $('edits').textContent);
await set(radio('sound', 'wide'), true);
$('convert').click();
await wait(() => !$('done').hidden || !$('failed').hidden, 'convert wide');
check('converts with the effect and edits', $('done-facts').textContent.includes('surround effect at 80%') && $('done-facts').textContent.includes('noise removed, tone changed'), $('done-facts').textContent);
$('again').click();
check('edits are gone for the next video', !$('noise').checked && $('tone-3').value === '0');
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
