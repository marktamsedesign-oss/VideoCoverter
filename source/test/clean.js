// Adds known hiss, hum and echo to speech, lets the page's own check find them, removes them, and measures
// what is left. The clean speech is known, so changes to the voice can be measured too.
import { readFileSync } from 'node:fs';
import { analyzeSound } from '../src/analysis.js';
import { SoundChain } from '../src/chain.js';

const dir = process.argv[2];
const RATE = 48000;
const load = (f) => { const b = readFileSync(`${dir}/${f}`); return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice(); };
let seed = 7;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 31 - 1; };
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += random(); return s / Math.SQRT2; };
const dB = p => 10 * Math.log10(p + 1e-15);
const power = (a, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return s / Math.max(1, to - from); };
const level = (a, want) => { const g = 10 ** ((want - dB(power(a))) / 20); return a.map(x => x * g); };
const add = (...xs) => xs[0].map((v, i) => { for (let j = 1; j < xs.length; j++) v += xs[j][i]; return v; });

const speech1 = level(load('voice1.f32'), -23);
const speech2 = level(load('voice2.f32'), -23);
const noise = (n, want, soft) => { const a = new Float32Array(n); let lp = 0; for (let i = 0; i < n; i++) { const w = gauss(); lp += (w - lp) * soft; a[i] = lp; } return level(a, want); };
const hum = (n, base, want, list = [1, 0.6, 0.4, 0, 0.2]) => level(Float32Array.from({ length: n }, (_, i) => list.reduce((s, g, h) => s + g * Math.sin(2 * Math.PI * base * (h + 1) * i / RATE + h), 0)), want);
/** Room: direct sound, then noise that fades by 60 dB in `fade` seconds. */
const room = (x, fade, ratio) => {
	const n = Math.round(fade * RATE * 1.1);
	const h = Float32Array.from({ length: n }, (_, i) => (i < 240 ? 0 : gauss() * 10 ** (-3 * i / RATE / fade)));
	const g = Math.sqrt(10 ** (-ratio / 10) / (power(h) * n));
	const size = 2 ** Math.ceil(Math.log2(x.length + n));
	return convolve(x, h.map(v => v * g), size);
};
const { FFT } = await import('../src/fft.js');
const convolve = (x, h, size) => {
	const f = new FFT(size);
	const [ar, ai, br, bi] = [0, 0, 0, 0].map(() => new Float64Array(size));
	ar.set(x); br.set(h);
	f.forward(ar, ai); f.forward(br, bi);
	for (let k = 0; k < size; k++) { const r = ar[k] * br[k] - ai[k] * bi[k]; ai[k] = ar[k] * bi[k] + ai[k] * br[k]; ar[k] = r; }
	f.inverse(ar, ai);
	return Float32Array.from({ length: x.length }, (_, i) => ar[i] / size);
};
export const analyze = (list) => {
	const n = list[0].length;
	return analyzeSound(async (from, to) => {
		const [a, b] = [Math.round(from * RATE), Math.min(n, Math.round(to * RATE))];
		const data = new Float32Array((b - a) * list.length);
		for (let i = a; i < b; i++) list.forEach((c, k) => { data[(i - a) * list.length + k] = c[i]; });
		return { data, channels: list.length, sampleRate: RATE };
	}, n / RATE);
};
const run = (list, settings, analysis) => {
	const n = list[0].length;
	const chain = new SoundChain({ sampleRate: RATE, channels: list.length, settings: { sound: 'stereo', left: 1, right: 1, strength: 0.7, ...settings }, analysis });
	const input = new Float32Array((n + chain.latency) * list.length);
	for (let i = 0; i < n; i++) list.forEach((c, k) => { input[i * list.length + k] = c[i]; });
	const left = new Float32Array(n); const right = new Float32Array(n);
	for (let at = 0; at < n + chain.latency; at += 1000) {
		const out = chain.process(input.slice(at * list.length, Math.min(n + chain.latency, at + 1000) * list.length));
		for (let i = 0; i < out.length / 2; i++) { const t = at + i - chain.latency; if (t >= 0 && t < n) { left[t] = out[i * 2]; right[t] = out[i * 2 + 1]; } }
	}
	return { left, right };
};
/** Frames of 20 ms where the clean speech is clearly on, and clearly off for a while already. */
const frames = (clean) => {
	const step = RATE * 0.02;
	const on = []; const off = []; const tail = [];
	let quiet = 0;
	for (let i = 0; i + step <= clean.length; i += step) {
		const l = dB(power(clean, i, i + step));
		if (l > -33) on.push(i);
		quiet = l < -60 ? quiet + 1 : 0;
		if (quiet > 4 && quiet < 20) tail.push(i);
		if (quiet > 12) off.push(i);
	}
	return { on, off, tail, step };
};
const at = (x, list, step) => dB(list.reduce((s, i) => s + power(x, i, i + step), 0) / list.length);
/** How closely the result follows the clean voice, in dB (level differences don't count). */
const likeness = (clean, x) => {
	let xy = 0; let xx = 0;
	for (let i = 0; i < clean.length; i++) { xy += clean[i] * x[i]; xx += clean[i] ** 2; }
	const g = xy / xx;
	let e = 0;
	for (let i = 0; i < clean.length; i++) e += (x[i] - g * clean[i]) ** 2;
	return 10 * Math.log10(g * g * xx / e);
};
const toneLevel = (x, hz) => { let a = 0; let b = 0; const n = Math.floor(x.length / RATE) * RATE; for (let i = 0; i < n; i++) { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / n); a += x[i] * w * Math.cos(2 * Math.PI * hz * i / RATE); b += x[i] * w * Math.sin(2 * Math.PI * hz * i / RATE); } return 20 * Math.log10(4 * Math.hypot(a, b) / n + 1e-9); };

/** Level around one frequency. */
const band = (x, hz) => { const size = 2048; const f = new FFT(size); let p = 0; const k = Math.round(hz * size / RATE); for (let at = 0; at + size <= x.length; at += size) { const re = Float64Array.from({ length: size }, (_, i) => x[at + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))); const im = new Float64Array(size); f.forward(re, im); for (let j = k - 1; j <= k + 1; j++) p += re[j] ** 2 + im[j] ** 2; } return dB(p); };

let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); };
const f1 = n => n.toFixed(1);

const calibration = await analyze([noise(RATE * 20, -40, 1)]);
check('level of pure noise', Math.abs(calibration.noiseLevel + 40) < 0.7, `${f1(calibration.noiseLevel)} dB, really -40`);
for (const [who, clean] of [['voice 1', speech1], ['voice 2', speech2]].filter(x => !process.argv[3] || x[0].endsWith(process.argv[3]))) {
	const n = clean.length;
	const fr = frames(clean);
	console.log(`\n${who}: ${f1(n / RATE)} s`);
	{
		const a = await analyze([clean]);
		check('clean voice: no hum or strong noise found', !a.hum && a.noiseLevel < -45, `noise ${f1(a.noiseLevel)} dB, hum ${a.hum?.hz ?? 'none'}, fades in ${a.fadeTime?.toFixed(2)} s`);
		const y = run([clean], { noise: 0.7 }, a).left;
		check('clean voice hardly touched', likeness(clean, y) > 25, `likeness ${f1(likeness(clean, y))} dB`);
	}
	for (const [name, want, soft] of [['hiss 20 dB below the voice', -43, 1], ['fan rumble 15 dB below', -38, 0.03], ['hiss 10 dB below', -33, 1]]) {
		const x = add(clean, noise(n, want, soft));
		const a = await analyze([x]);
		check(`${name}: level found`, Math.abs(a.noiseLevel - want) < 3 && !a.hum, `${f1(a.noiseLevel)} dB, really ${want}`);
		const y = run([x], { noise: 0.7 }, a).left;
		const less = at(x, fr.off, fr.step) - at(y, fr.off, fr.step);
		const voice = at(y, fr.on, fr.step) - at(clean, fr.on, fr.step);
		check(`${name}: less in pauses`, less > 14, `${f1(less)} dB less`);
		check(`${name}: voice level`, Math.abs(voice) < 1.5, `${f1(voice)} dB`);
		check(`${name}: closer to the clean voice`, likeness(clean, y) > likeness(clean, x), `${f1(likeness(clean, x))} -> ${f1(likeness(clean, y))} dB`);
	}
	for (const base of [60.03, 49.95]) {
		const x = add(clean, hum(n, base, -35));
		const a = await analyze([x]);
		check(`hum ${base} Hz found`, !!a.hum && Math.abs(a.hum.hz - base) < 0.15, a.hum ? `${a.hum.hz.toFixed(2)} Hz, ${a.hum.tones.length} tones` : 'no');
		const y = run([x], { noise: 0.7 }, a).left;
		const cut = [1, 2, 3, 5].map(h => toneLevel(x, base * h) - toneLevel(y, base * h));
		check('hum cut', at(x, fr.off, fr.step) - at(y, fr.off, fr.step) > 20, `${f1(at(x, fr.off, fr.step) - at(y, fr.off, fr.step))} dB less in pauses, tones ${cut.map(f1).join('/')} dB`);
		check('voice level', Math.abs(at(y, fr.on, fr.step) - at(clean, fr.on, fr.step)) < 1.5, `${f1(at(y, fr.on, fr.step) - at(clean, fr.on, fr.step))} dB, likeness ${f1(likeness(clean, x))} -> ${f1(likeness(clean, y))} dB`);
	}
	for (const [fade, ratio] of [[0.4, 3], [0.7, 2], [1.0, 0]]) {
		const wet = room(clean, fade, ratio);
		const x = add(clean, wet);
		const a = await analyze([x]);
		const y = run([x], { echo: 0.7 }, a).left;
		const less = at(x, fr.tail, fr.step) - at(y, fr.tail, fr.step);
		const voice = at(y, fr.on, fr.step) - at(clean, fr.on, fr.step);
		check(`echo that fades in ${fade} s`, less > 6 && Math.abs(voice) < 2.5, `estimated ${a.fadeTime?.toFixed(2)} s, ${f1(less)} dB less after words, voice ${f1(voice)} dB (with echo ${f1(at(x, fr.on, fr.step) - at(clean, fr.on, fr.step))}), likeness ${f1(likeness(clean, x))} -> ${f1(likeness(clean, y))} dB`);
	}
}
if (!process.argv[3] || process.argv[3] === '3') {
	console.log('\ntogether');
	const n = speech1.length;
	const back = speech2.length < n ? new Float32Array(n).map((_, i) => speech2[i] ?? 0) : speech2.slice(0, n);
	const six = [level(back, -35), level(back, -34), speech1, new Float32Array(n), level(back, -40), level(noise(n, -30, 0.2), -40)].map(c => add(c, noise(n, -45, 1)));
	const a = await analyze(six);
	const all = { sound: 'wide', noise: 0.7, echo: 0.6, tone: [12, 12, 6, 12, 6, 12], left: 2, right: 2 };
	const loud = run(six, all, a);
	const peak = Math.max(...[loud.left, loud.right].map(c => c.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
	check('everything at full never clips', peak <= 0.951, `peak ${peak.toFixed(3)}`);
	// The sample starts its tools 1.5 s early; the file has them running from the start
	const s = { sound: 'wide', noise: 0.7, echo: 0.6, tone: [3, 0, 0, 4, 0, -3] };
	const file = run(six, s, a).left;
	const start = 5 * RATE;
	const sample = run(six.map(c => c.slice(start - 1.5 * RATE)), s, a).left.slice(1.5 * RATE);
	let e = 0; let w = 0;
	for (let i = 0; i < 4 * RATE; i++) { e += (file[start + i] - sample[i]) ** 2; w += file[start + i] ** 2; }
	check('sample sounds like the file', dB(e / w) < -30, `difference ${f1(dB(e / w))} dB`);
	const b = run([speech1], { tone: [0, 0, 0, 6, 0, 0] }).left;
	check('Voices +6 dB raises 1.8 kHz by 6 dB', Math.abs(band(b, 1800) - band(speech1, 1800) - 6) < 0.7 && Math.abs(band(b, 150) - band(speech1, 150)) < 0.5, `${f1(band(b, 1800) - band(speech1, 1800))} dB, at 150 Hz ${f1(band(b, 150) - band(speech1, 150))} dB`);
	// Music: chords with soft ends, and nothing to clean
	const music = level(Float32Array.from({ length: RATE * 16 }, (_, i) => { const t = i / RATE; const c = Math.floor(t) % 4; return [262, 330, 392, 523].reduce((x, f, k) => x + Math.sin(2 * Math.PI * f * [1, 1.122, 0.944, 1.335][c] * t) * Math.exp(-2.5 * (t % 1)) / (k + 1), 0); }), -20);
	const m = await analyze([music]);
	const cleaned = run([music], { noise: 0.7 }, m).left;
	const dry = run([music], { echo: 0.6 }, m).left;
	console.log(`  info music without noise: remove noise changes its level by ${f1(dB(power(cleaned)) - dB(power(music)))} dB, reduce echo by ${f1(dB(power(dry)) - dB(power(music)))} dB; hum found: ${m.hum ? 'yes' : 'no'}`);
}
console.log(failures ? `\n${failures} failed` : '\nAll cleaning checks passed');
process.exit(failures ? 1 : 0);
