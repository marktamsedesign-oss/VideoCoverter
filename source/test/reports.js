// Makes recordings with one known problem each, writes the page's report for each, applies the fix that the
// page suggests, and measures the result.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { analyzeSound } from '../src/analysis.js';
import { SoundChain } from '../src/chain.js';
import { diagnose } from '../src/diagnose.js';
import { FFT } from '../src/fft.js';
import { soundReport } from '../src/report.js';

const [dir, out] = process.argv.slice(2);
if (out) mkdirSync(out, { recursive: true });
const RATE = 48000;
const load = (f) => { const b = readFileSync(`${dir}/${f}`); return new Float32Array(b.buffer, b.byteOffset, b.length / 4).slice(); };
let seed = 11;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 31 - 1; };
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += random(); return s / Math.SQRT2; };
const dB = p => 10 * Math.log10(p + 1e-15);
const power = a => a.reduce((s, v) => s + v * v, 0) / a.length;
const level = (a, want) => { const g = 10 ** ((want - dB(power(a))) / 20); return a.map(x => x * g); };
const add = (...xs) => xs[0].map((v, i) => { for (let j = 1; j < xs.length; j++) v += xs[j][i]; return v; });
const [v1, v2] = [level(load('voice1.f32'), -23), level(load('voice2.f32'), -23)];
// Two voices taking turns, about 100 s, with short and long pauses
const parts = [v1, new Float32Array(RATE), v2, new Float32Array(RATE * 2)];
const once = parts.reduce((s, p) => s + p.length, 0);
const voice = new Float32Array(once * 3);
for (let r = 0, at = 0; r < 3; r++) for (const p of parts) { voice.set(p, at); at += p.length; }
const N = voice.length;
const make = f => Float32Array.from({ length: N }, (_, i) => f(i));
const noise = (want, soft) => { let a = 0; return level(make(() => { a += (gauss() - a) * soft; return a; }), want); };
const rumble = (want) => { let a = 0; let b = 0; return level(make(() => { a += (gauss() - a) * 0.006; b += (a - b) * 0.006; return b; }), want); };
const tone = (hz, want, on = () => 1) => level(make(i => Math.sin(2 * Math.PI * hz * i / RATE) * on(i / RATE)), want);
const hum = (base, want) => level(make(i => [1, 0.5, 0.5, 0.1, 0.25].reduce((s, g, h) => s + g * Math.sin(2 * Math.PI * base * (h + 1) * i / RATE + h), 0)), want);
const room = (x, fade, ratio) => {
	const n = Math.round(fade * RATE * 1.1);
	const h = Float32Array.from({ length: n }, (_, i) => (i < 240 ? 0 : gauss() * 10 ** (-3 * i / RATE / fade)));
	const g = Math.sqrt(10 ** (-ratio / 10) / (power(h) * n));
	const size = 2 ** Math.ceil(Math.log2(x.length + n));
	const f = new FFT(size);
	const [ar, ai, br, bi] = [0, 0, 0, 0].map(() => new Float64Array(size));
	ar.set(x); for (let i = 0; i < n; i++) br[i] = h[i] * g;
	f.forward(ar, ai); f.forward(br, bi);
	for (let k = 0; k < size; k++) { const r = ar[k] * br[k] - ai[k] * bi[k]; ai[k] = ar[k] * bi[k] + ai[k] * br[k]; ar[k] = r; }
	f.inverse(ar, ai);
	return Float32Array.from({ length: x.length }, (_, i) => ar[i] / size);
};
// A soft pad and bass under a tune: steady sounds that are music, not a fault
const music = level(make((i) => {
	const t = i / RATE;
	const chord = [[220, 261.6, 329.6], [174.6, 220, 261.6], [196, 246.9, 293.7], [164.8, 207.7, 246.9]][Math.floor(t / 2) % 4];
	const beat = t % 0.5;
	return chord.reduce((s, f) => s + Math.sin(2 * Math.PI * f * t) * 0.5, 0)
		+ Math.sin(2 * Math.PI * chord[0] / 2 * t) * Math.exp(-4 * beat)
		+ Math.sin(2 * Math.PI * chord[Math.floor(t * 2) % 3] * 4 * t) * Math.exp(-6 * beat);
}), -20);

const cases = {
	'clean-voice': { sound: [voice], expect: [], not: ['hum', 'tone', 'noise', 'echo', 'clipping', 'changing'] },
	'hum-60': { sound: [add(voice, hum(60.02, -38))], expect: ['hum'], not: ['tone', 'echo'], noise: hum(60.02, -38) },
	'hum-50': { sound: [add(voice, hum(49.97, -38))], expect: ['hum'], not: ['tone', 'echo'], noise: hum(49.97, -38) },
	hiss: { sound: [add(voice, noise(-42, 1))], expect: ['noise:Hiss'], not: ['hum', 'tone', 'echo'], noise: noise(-42, 1) },
	rumble: { sound: [add(voice, rumble(-36))], expect: ['noise:Rumble'], not: ['tone', 'echo'], noise: rumble(-36) },
	fan: { sound: [add(voice, noise(-38, 0.06))], expect: ['noise:Steady background noise'], not: ['hum', 'tone', 'echo'], noise: noise(-38, 0.06) },
	whine: { sound: [add(voice, tone(3150, -45))], expect: ['tone'], not: ['hum', 'noise', 'echo'], noise: tone(3150, -45) },
	'high-whine': { sound: [add(voice, tone(15625, -50))], expect: ['tone'], not: ['hum', 'noise', 'echo'], noise: tone(15625, -50) },
	echo: { sound: [add(voice, room(voice, 0.9, 2))], expect: ['echo'], not: ['hum', 'tone', 'noise'] },
	'noise-comes-and-goes': { sound: [add(voice, noise(-30, 0.3).map((v, i) => (i > N * 0.5 && i < N * 0.72 ? v : v * 0.004)))], expect: ['changing'], not: ['hum', 'tone'] },
	'too-loud': { sound: [voice.map(v => Math.max(-1, Math.min(1, v * 9)))], expect: ['clipping'], not: ['hum', 'tone'] },
	'left-only': { sound: [voice, new Float32Array(N)], expect: ['oneside'], not: ['hum', 'tone', 'noise'] },
	music: { sound: [music, music], expect: [], not: ['hum', 'tone'] },
	'hum-hiss-whine': { sound: [add(voice, hum(60.02, -40), noise(-45, 1), tone(7350, -48))], expect: ['hum', 'noise:Hiss', 'tone'], not: ['echo'], noise: add(hum(60.02, -40), noise(-45, 1), tone(7350, -48)) },
};
const run = (list, settings, analysis) => {
	const chain = new SoundChain({ sampleRate: RATE, channels: list.length, settings, analysis });
	const result = new Float32Array(N);
	for (let at = 0; at < N + chain.latency; at += 4800) {
		const data = new Float32Array(4800 * list.length);
		for (let i = 0; i < 4800; i++) list.forEach((c, k) => { data[i * list.length + k] = c[at + i] ?? 0; });
		const y = chain.process(data);
		for (let i = 0; i < 4800; i++) { const t = at + i - chain.latency; if (t >= 0 && t < N) result[t] = y[i * 2]; }
	}
	return result;
};
// Long pauses only, half a second after the last word
const pauses = []; let still = 0;
for (let i = 0; i < N; i++) { still = Math.abs(voice[i]) < 1e-4 ? still + 1 : 0; if (still > RATE / 2) pauses.push(i); }
const inPauses = x => dB(pauses.reduce((s, i) => s + x[i] ** 2, 0) / pauses.length);
const likeness = (x) => { let xy = 0; let xx = 0; for (let i = 0; i < N; i++) { xy += voice[i] * x[i]; xx += voice[i] ** 2; } const g = xy / xx; let e = 0; for (let i = 0; i < N; i++) e += (x[i] - g * voice[i]) ** 2; return 10 * Math.log10(g * g * xx / e); };

const plain = { sound: 'stereo', strength: 0.7, left: 1, right: 1, noise: 0, echo: 0, cuts: [], tone: [0, 0, 0, 0, 0, 0] };
let failures = 0;
const wanted = process.argv[4]?.split(',') ?? Object.keys(cases);
for (const name of wanted) {
	const { sound, expect, not } = cases[name];
	const a = await analyzeSound(async (from, to) => {
		const [x, y] = [Math.round(from * RATE), Math.min(N, Math.round(to * RATE))];
		const data = new Float32Array((y - x) * sound.length);
		for (let i = x; i < y; i++) sound.forEach((c, k) => { data[(i - x) * sound.length + k] = c[i]; });
		return { data, channels: sound.length, sampleRate: RATE };
	}, N / RATE);
	const found = diagnose(a).filter(d => d.found);
	const has = e => found.some(d => (e.includes(':') ? `${d.id}:${d.title}` === e : d.id === e));
	const ok = expect.every(has) && !not.some(has);
	if (!ok) failures++;
	const s = structuredClone(plain);
	for (const { fix } of found) {
		if (fix?.type === 'noise') s.noise = Math.max(s.noise, fix.amount / 100);
		if (fix?.type === 'echo') s.echo = fix.amount / 100;
		if (fix?.type === 'cut') s.cuts.push({ from: fix.from, to: fix.to });
		if (fix?.type === 'same') s.sound = 'same';
	}
	const changed = s.noise || s.echo || s.cuts.length;
	const y = changed ? run(sound, s, a) : null;
	const result = y ? `pauses ${inPauses(sound[0]).toFixed(0)} -> ${inPauses(y).toFixed(0)} dB, likeness to the clean voice ${likeness(sound[0]).toFixed(1)} -> ${likeness(y).toFixed(1)} dB` : 'no change suggested';
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${found.map(d => `${d.title} (${d.sure})`).join(', ') || 'nothing wrong found'}; ${result}`);
	const text = soundReport({ analysis: a, source: `AAC, ${sound.length === 1 ? 'mono' : 'stereo'}`, duration: N / RATE, spot: 30, settings: plain });
	if (process.env.SHOW) console.log(text, `\n(${text.length} characters)\n`);
	if (out) writeFileSync(`${out}/${name}.txt`, `${text}\n\n---- not part of the report ----\nWhat it really was: ${name}\nSuggested by the page: ${found.filter(d => d.fix).map(d => JSON.stringify(d.fix)).join(' ') || 'nothing'}\nMeasured after that: ${result}\n`);
}
console.log(failures ? `${failures} failed` : 'All reports right');
process.exit(failures ? 1 : 0);
