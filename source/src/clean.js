// Takes steady noise and room echo out of sound, piece by piece in the frequency domain.
//
// Noise: the check of the video (analysis.js) measured how loud the steady background is at every frequency.
// Whatever is not clearly above that level is turned down. Hum is cut out with narrow filters first.
// Echo: what still rings a moment after a sound can be predicted from how fast sound fades in this room, and
// that part is turned down. The start of an echo overlaps the voice itself, so it can't be removed completely.

import { FFT, rootHann } from './fft.js';
import { Biquad, notch } from './filters.js';

/** Window length: about 43 ms at any sample rate. */
export const frameSize = rate => 2 ** Math.round(Math.log2(rate * 0.0427));
const OVERLAP = 4;
const SMOOTH = 0.96;
/** Echo later than this counts as echo; earlier it is part of the sound. */
const ECHO_AFTER = 0.045;
const ECHO_SHARE = 0.3;

/** Noise level per frequency for another sample rate or window than the one it was measured with. */
export const fitNoise = (noise, fromRate, toRate) => {
	if (fromRate === toRate) return noise;
	const size = frameSize(toRate);
	return noise.map((levels) => {
		const fromSize = (levels.length - 1) * 2;
		const scale = (size / fromSize) * (toRate / fromRate);
		return Float32Array.from({ length: size / 2 + 1 }, (_, k) => {
			const bin = (k * toRate / size) / (fromRate / fromSize);
			const i = Math.min(levels.length - 1, Math.round(bin));
			return bin > levels.length ? 0 : levels[i] * scale;
		});
	});
};

export class Cleaner {
	/**
	 * noise, echo: strength 0 (off) to 1. analysis: from analyzeSound().
	 */
	constructor({ sampleRate, channels, noise, echo, analysis }) {
		this.channels = channels;
		const size = this.size = frameSize(sampleRate);
		this.hop = size / OVERLAP;
		this.latency = size;
		this.fft = new FFT(size);
		this.window = rootHann(size);
		this.scale = 2 / (OVERLAP * size);
		this.bins = size / 2 + 1;

		this.noiseFloor = 10 ** (-(6 + 18 * noise) / 20);
		this.echoFloor = 10 ** (-(4 + 12 * echo) / 20);
		const more = 1 + 0.8 * noise;
		this.noise = noise && analysis
			? fitNoise(analysis.noise, analysis.sampleRate, sampleRate).map(x => x.map(v => v * more)) : null;
		this.notches = noise && analysis?.hum
			? analysis.hum.tones.filter(f => f < sampleRate * 0.45).map(f => new Biquad(notch(f, 2, sampleRate), channels)) : [];

		this.back = Math.max(1, Math.round(ECHO_AFTER * sampleRate / this.hop));
		const fade = analysis?.fadeTime ?? 0.6;
		this.fading = 10 ** (-6 * (this.hop / sampleRate) / fade); // Per step
		this.echoLevel = echo ? (0.7 + 0.6 * echo) * this.fading ** this.back : 0;
		// Sound power is followed a little slower than it changes, so that the prediction is steady
		this.follow = 0.45;

		this.input = Array.from({ length: channels }, () => new Float64Array(size));
		this.output = Array.from({ length: channels }, () => new Float64Array(size));
		this.kept = Array.from({ length: channels }, () => new Float32Array(this.bins));
		this.ringing = Array.from({ length: channels }, () => new Float32Array(this.bins));
		this.before = Array.from({ length: channels }, () => new Float32Array(this.bins));
		this.past = Array.from({ length: channels }, () => Array.from({ length: this.back }, () => new Float32Array(this.bins)));
		this.filled = 0; // Samples waiting for the next window
		this.frame = 0;
		this.none = new Float32Array(this.bins);
		for (const name of ['powerA', 'powerB', 'gainA', 'gainB']) this[name] = new Float64Array(this.bins);
		this.re = new Float64Array(size);
		this.im = new Float64Array(size);
	}

	/** Interleaved, in place. Comes out `latency` samples later. */
	process(data) {
		const { channels, size, hop } = this;
		for (const f of this.notches) f.process(data, channels);
		const frames = data.length / channels;
		let at = 0;
		while (at < frames) {
			const n = Math.min(frames - at, hop - this.filled);
			for (let c = 0; c < channels; c++) {
				const input = this.input[c];
				const output = this.output[c];
				for (let i = 0; i < n; i++) {
					const k = (at + i) * channels + c;
					input[size - hop + this.filled + i] = data[k];
					data[k] = output[this.filled + i];
				}
			}
			this.filled += n;
			at += n;
			if (this.filled === hop) {
				this.filled = 0;
				this.transform();
			}
		}
	}

	/** One window for all channels, two at a time. */
	transform() {
		const { channels, size, hop, bins, fft, window, scale, re, im } = this;
		for (let c = 0; c < channels; c += 2) {
			const two = c + 1 < channels;
			const inA = this.input[c];
			const inB = two ? this.input[c + 1] : null;
			for (let i = 0; i < size; i++) {
				re[i] = inA[i] * window[i];
				im[i] = two ? inB[i] * window[i] : 0;
			}
			fft.forward(re, im);
			// Two real sounds went in as one complex sound; this is the power of each
			const { powerA, powerB } = this;
			for (let k = 0; k < bins; k++) {
				const m = k === 0 || k === size / 2 ? k : size - k;
				powerA[k] = ((re[k] + re[m]) ** 2 + (im[k] - im[m]) ** 2) / 4;
				powerB[k] = ((im[k] + im[m]) ** 2 + (re[m] - re[k]) ** 2) / 4;
			}
			this.findGains(c, powerA, this.gainA);
			if (two) this.findGains(c + 1, powerB, this.gainB);
			const { gainA, gainB } = this;
			for (let k = 0; k < bins; k++) {
				const m = k === 0 || k === size / 2 ? k : size - k;
				const ar = (re[k] + re[m]) / 2 * gainA[k];
				const ai = (im[k] - im[m]) / 2 * gainA[k];
				const br = two ? (im[k] + im[m]) / 2 * gainB[k] : 0;
				const bi = two ? (re[m] - re[k]) / 2 * gainB[k] : 0;
				re[k] = ar - bi;
				im[k] = ai + br;
				if (m !== k) {
					re[m] = ar + bi;
					im[m] = br - ai;
				}
			}
			fft.inverse(re, im);
			for (let n = 0; n < (two ? 2 : 1); n++) {
				const y = n ? im : re;
				const output = this.output[c + n];
				output.copyWithin(0, hop);
				output.fill(0, size - hop);
				for (let i = 0; i < size; i++) output[i] += y[i] * window[i] * scale;
				this.input[c + n].copyWithin(0, hop);
			}
		}
		this.frame++;
	}

	/** How much of each frequency to keep. */
	findGains(c, power, gains) {
		const { bins, echoLevel, fading, follow, noiseFloor, echoFloor } = this;
		const noise = this.noise?.[c] ?? this.none;
		const kept = this.kept[c];
		const ringing = this.ringing[c];
		const before = this.before[c];
		const late = this.past[c][this.frame % this.back];
		for (let k = 0; k < bins; k++) {
			const p = power[k];
			let echo = 0;
			if (echoLevel) {
				// The room's ringing is fed by a share of each sound and fades at the measured speed
				const ring = fading * ((1 - ECHO_SHARE) * ringing[k] + ECHO_SHARE * before[k]);
				ringing[k] = ring;
				before[k] += (p - before[k]) * follow;
				echo = echoLevel * late[k];
				late[k] = ring;
			}
			const unwanted = noise[k] + echo + 1e-12;
			const over = p / unwanted - 1;
			const prior = SMOOTH * Math.min(1e4, kept[k] / unwanted) + (1 - SMOOTH) * (over > 0 ? over : 0);
			const lowest = (noise[k] * noiseFloor + echo * echoFloor + 1e-12) / unwanted;
			const wanted = prior / (1 + prior);
			const g = wanted > lowest ? wanted : lowest;
			kept[k] = g * g * p;
			gains[k] = g;
		}
	}
}
