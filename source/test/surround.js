// Measures the surround effect directly on made-up sound. Compares it with the plain stereo mix.
import { SurroundEffect } from '../src/surround.js';
import { mixToStereo } from '../src/audio.js';

const RATE = 48000;
const N = RATE * 8;
const dB = x => 20 * Math.log10(Math.max(x, 1e-9));
const rms = (a, from = RATE * 2) => { let s = 0; for (let i = from; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / (a.length - from)); };
let seed = 1;
const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 31 - 1; };
/** Pink-ish noise in bursts, roughly like a voice or music. */
const noise = (level, burst = 0) => {
	const a = new Float32Array(N);
	let lp = 0; let lp2 = 0;
	for (let i = 0; i < N; i++) {
		const w = random();
		lp += (w - lp) * 0.02; lp2 += (w - lp2) * 0.2;
		const on = burst ? 0.5 + 0.5 * Math.sin(2 * Math.PI * burst * i / RATE) : 1;
		a[i] = (lp * 3 + lp2 + w * 0.1) * on;
	}
	const r = rms(a, 0);
	return a.map(x => x * level / r);
};
const interleave = list => { const out = new Float32Array(N * list.length); for (let i = 0; i < N; i++) list.forEach((c, k) => { out[i * list.length + k] = c[i]; }); return out; };
const run = (channels, strength, gains = { left: 1, right: 1 }) => {
	const input = interleave(channels);
	const n = channels.length;
	const fx = new SurroundEffect({ sampleRate: RATE, channels: n, strength });
	const out = new Float32Array(N * 2);
	const block = 1024; // In blocks, like the real thing
	for (let f = 0; f < N; f += block) out.set(fx.process(input.subarray(f * n, Math.min(N, f + block) * n), gains), f * 2);
	return { out, plain: mixToStereo(input, n, false, gains), delay: fx.limiter.size };
};
const parts = (x) => {
	const l = new Float32Array(N); const r = new Float32Array(N); const mid = new Float32Array(N); const side = new Float32Array(N);
	let peak = 0; let lr = 0; let ll = 0; let rr = 0;
	for (let i = 0; i < N; i++) {
		l[i] = x[i * 2]; r[i] = x[i * 2 + 1];
		mid[i] = (l[i] + r[i]) / 2; side[i] = (l[i] - r[i]) / 2;
		peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
		if (i > RATE * 2) { lr += l[i] * r[i]; ll += l[i] ** 2; rr += r[i] ** 2; }
	}
	return { l, r, mid, side, peak, correlation: lr / Math.sqrt(ll * rr) };
};
let failures = 0;
const check = (name, ok, detail) => { if (!ok) failures++; console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`); };
/** Difference between two mono sums, relative to the sum itself. */
const monoError = (fx, plain, delay) => {
	const d = new Float32Array(N - delay);
	for (let i = 0; i < d.length; i++) d[i] = fx.mid[i + delay] - plain.mid[i];
	return dB(rms(d)) - dB(rms(plain.mid));
};

const quiet = new Float32Array(N);
const voice = noise(0.08, 3);
const [a, b, c, d] = [noise(0.05), noise(0.05), noise(0.05), noise(0.05)];
const add = (...xs) => xs[0].map((_, i) => xs.reduce((s, x) => s + x[i], 0));
const sources = {
	'mono': [voice],
	'stereo with the same sound on both sides': [voice, voice],
	'normal stereo (voice in the middle, music around)': [add(voice, a, c), add(voice, b, c)],
	'5.1 with voice in the center and rear sound': [a, b, voice, quiet, c, d],
	'5.1 with only a voice': [quiet, quiet, voice, quiet, quiet, quiet],
	'7.1': [a, b, voice, quiet, c, d, d, c],
};
for (const [name, channels] of Object.entries(sources)) {
	console.log(name);
	for (const strength of [0.7, 1]) {
		const { out, plain, delay } = run(channels, strength);
		const fx = parts(out); const pl = parts(plain);
		const width = x => dB(rms(x.side)) - dB(rms(x.mid));
		const text = `strength ${strength * 100}%, side vs middle ${width(pl) < -100 ? 'none' : width(pl).toFixed(1)} -> ${width(fx) < -100 ? 'none' : width(fx).toFixed(1)} dB, likeness of L and R ${pl.correlation.toFixed(2)} -> ${fx.correlation.toFixed(2)}`;
		if (name === '5.1 with only a voice') check('voice stays dry in the middle', width(fx) < -80, text);
		else check('wider', width(fx) > width(pl) + 1.5, text);
		check('not turned inside out', fx.correlation > -0.1 && width(fx) < 0.5, fx.correlation.toFixed(2));
		check('mono sum same as plain', monoError(fx, pl, delay) < -40, `${monoError(fx, pl, delay).toFixed(0)} dB difference`);
		check('left and right equally loud', Math.abs(dB(rms(fx.l)) - dB(rms(fx.r))) < 1, `${(dB(rms(fx.l)) - dB(rms(fx.r))).toFixed(2)} dB`);
		check('louder by at most 3 dB', dB(rms(fx.l)) - dB(rms(pl.l)) < 3, `${(dB(rms(fx.l)) - dB(rms(pl.l))).toFixed(1)} dB`);
	}
}
console.log('very loud sources');
for (const n of [1, 2, 6]) {
	const loud = Array.from({ length: n }, () => noise(0.35).map(x => Math.max(-1, Math.min(1, x))));
	const { out } = run(loud, 1, { left: 1.5, right: 1.5 });
	check(`${n} channels at 150% never clip`, parts(out).peak <= 0.951, `peak ${parts(out).peak.toFixed(3)}`);
}
console.log('volumes');
{
	const x = parts(run([voice], 0.7, { left: 0.5, right: 1 }).out);
	const y = parts(run([voice], 0.7).out);
	check('left at 50%', Math.abs(dB(rms(x.l)) - dB(rms(y.l)) + 6.02) < 0.1 && Math.abs(dB(rms(x.r)) - dB(rms(y.r))) < 0.1, `L ${(dB(rms(x.l)) - dB(rms(y.l))).toFixed(2)}, R ${(dB(rms(x.r)) - dB(rms(y.r))).toFixed(2)} dB`);
	const z = run([a, b, voice, quiet, c, d], 0);
	const p = parts(z.plain); const q = parts(z.out);
	check('strength 0 is plain stereo', monoError({ mid: q.side }, { mid: p.side }, z.delay) < -80, 'same');
}
const t0 = performance.now();
run([a, b, voice, quiet, c, d], 0.7);
console.log(`speed: ${(8 / ((performance.now() - t0) / 1000)).toFixed(0)}x real time for 5.1`);
console.log(failures ? `${failures} failed` : 'All surround checks passed');
process.exit(failures ? 1 : 0);
