// Checks the sound of a whole video: spectrum over time, steady noise, hum, and how fast sound fades.
import { FFT, hann, rootHann } from './fft.js';
import { frameSize } from './clean.js';

export const COLUMNS = 160;
const PIECE = 0.6; // Seconds listened to in each column of a long video
const CELLS = 200; // Frequency steps on the graph, 20 Hz to 20 kHz
const LOW = 20;
const HIGH = 20000;
const LEVELS = 96; // Steps of 1.5 dB, from -144 dB
const HUM_TOP = 1000;
/** From the lowest levels of a steady noise to its average, measured with noise. */
const BIAS = 3.5;

/** Octaves for the level table, as [from, to] in Hz. */
export const OCTAVES = [[20, 45], [45, 90], [90, 180], [180, 355], [355, 710], [710, 1400], [1400, 2800], [2800, 5600], [5600, 11200], [11200, 20000]];

export const cellHz = i => LOW * (HIGH / LOW) ** ((i + 0.5) / CELLS);
export const hzCell = hz => Math.log(hz / LOW) / Math.log(HIGH / LOW) * CELLS;
const dB = power => 10 * Math.log10(power + 1e-15);
const middle = (list) => { const a = Float64Array.from(list).sort(); return a[a.length >> 1]; };

/** Strongest level in each frequency step, in dB below full scale, from one stretch of sound. */
class Spectrum {
	constructor(rate) {
		this.size = 2 ** Math.round(Math.log2(rate * 0.17));
		this.fft = new FFT(this.size);
		this.window = hann(this.size);
		this.re = new Float64Array(this.size);
		this.im = new Float64Array(this.size);
		this.edges = Array.from({ length: CELLS + 1 }, (_, i) => LOW * (HIGH / LOW) ** (i / CELLS) * this.size / rate);
	}

	power(sound, at) {
		for (let i = 0; i < this.size; i++) {
			this.re[i] = (sound[at + i] ?? 0) * this.window[i];
			this.im[i] = 0;
		}
		this.fft.forward(this.re, this.im);
		const k = (4 / this.size) ** 2; // A full-scale tone reads 0 dB
		const p = new Float64Array(this.size / 2);
		for (let i = 0; i < p.length; i++) p[i] = (this.re[i] ** 2 + this.im[i] ** 2) * k;
		return p;
	}

	cells(sound) {
		const sum = new Float64Array(CELLS);
		let n = 0;
		for (let at = 0; n === 0 || at + this.size <= sound.length; at += this.size / 2) {
			const p = this.power(sound, at);
			for (let c = 0; c < CELLS; c++) {
				const from = Math.round(this.edges[c]);
				const to = Math.max(from + 1, Math.round(this.edges[c + 1]));
				let max = 0;
				for (let i = from; i < to && i < p.length; i++) if (p[i] > max) max = p[i];
				sum[c] += max;
			}
			n++;
		}
		return sum.map(x => x / n);
	}
}

/** Collects one track's sound piece by piece; finish() gives the result. */
export class SoundCheck {
	constructor(rate, channels) {
		this.rate = rate;
		this.channels = channels;
		this.spectrum = new Spectrum(rate);
		this.columns = [];
		this.size = frameSize(rate);
		this.hop = this.size / 4;
		this.bins = this.size / 2 + 1;
		this.fft = new FFT(this.size);
		this.window = rootHann(this.size);
		this.counts = Array.from({ length: channels }, () => new Uint32Array(this.bins * LEVELS));
		this.seen = new Uint32Array(channels);
		this.fineSize = 2 ** Math.round(Math.log2(rate * 0.34)); // Steps of about 3 Hz
		this.fineFft = new FFT(this.fineSize);
		this.fineWindow = hann(this.fineSize);
		this.humBins = Math.ceil((HUM_TOP + 60) * this.fineSize / rate);
		this.humFrames = [];
		this.fades = [];
		this.loudness = [];
		this.peak = 0;
		this.quiet = []; // Quietest tenth of a second of each stretch, with its time
		this.clips = [];
		this.sides = [0, 0, 0];
	}

	/** One stretch of sound without gaps, interleaved. */
	add(data, time = 0) {
		const { channels, rate } = this;
		const frames = Math.floor(data.length / channels);
		const mono = new Float32Array(frames);
		for (let f = 0; f < frames; f++) {
			let s = 0;
			for (let c = 0; c < channels; c++) {
				const v = data[f * channels + c];
				s += v;
				if (v > this.peak) this.peak = v; else if (-v > this.peak) this.peak = -v;
			}
			mono[f] = s / Math.min(2, channels);
			if (channels > 1) {
				const l = data[f * channels];
				const r = data[f * channels + 1];
				this.sides[0] += l * l;
				this.sides[1] += r * r;
				this.sides[2] += l * r;
			}
		}
		this.findClips(data, frames, time);
		this.columns.push(this.spectrum.cells(mono));
		// Complete silence, as between scenes, says nothing about the noise in the rest
		if (!mono.some(v => Math.abs(v) > 2e-5)) return;
		for (let c = 0; c < channels; c += 2) this.measureNoise(data, frames, c);
		this.measureTones(mono);
		this.measureFade(mono, rate, time);
	}

	measureNoise(data, frames, c) {
		const { size, hop, bins, window, channels } = this;
		const two = c + 1 < channels;
		const re = new Float64Array(size);
		const im = new Float64Array(size);
		const list = two ? [c, c + 1] : [c];
		const smooth = list.map(() => new Float64Array(bins));
		let n = 0;
		for (let at = 0; at + size <= frames; at += hop, n++) {
			for (let i = 0; i < size; i++) {
				re[i] = data[(at + i) * channels + c] * window[i];
				im[i] = two ? data[(at + i) * channels + c + 1] * window[i] : 0;
			}
			this.fft.forward(re, im);
			for (let k = 0; k < bins; k++) {
				const m = k === 0 || k === size / 2 ? k : size - k;
				const powers = [((re[k] + re[m]) ** 2 + (im[k] - im[m]) ** 2) / 4, ((im[k] + im[m]) ** 2 + (re[m] - re[k]) ** 2) / 4];
				for (let j = 0; j < list.length; j++) {
					smooth[j][k] += (powers[j] - smooth[j][k]) * (n === 0 ? 1 : 0.2);
					if (n < 6) continue;
					const level = Math.max(0, Math.min(LEVELS - 1, Math.floor((dB(smooth[j][k]) + 124) / 1.5)));
					this.counts[list[j]][k * LEVELS + level]++;
				}
			}
			if (n >= 6) for (const ch of list) this.seen[ch]++;
		}
	}

	/** Three samples or more in a row at the very limit: the recording was too loud for its format. */
	findClips(data, frames, time) {
		const { channels, rate } = this;
		for (let c = 0; c < channels; c++) {
			let row = 0;
			for (let f = 0; f < frames; f++) {
				if (Math.abs(data[f * channels + c]) < 0.999) { row = 0; continue; }
				if (++row === 3) this.clips.push(time + f / rate);
			}
		}
	}

	measureTones(mono) {
		const { fineSize: size, fineFft, fineWindow } = this;
		const re = new Float64Array(size);
		const im = new Float64Array(size);
		for (let at = 0; at + size <= mono.length; at += size / 2) {
			for (let i = 0; i < size; i++) { re[i] = mono[at + i] * fineWindow[i]; im[i] = 0; }
			fineFft.forward(re, im);
			const p = new Float32Array(size / 2);
			for (let k = 0; k < p.length; k++) p[k] = dB((re[k] ** 2 + im[k] ** 2) * (4 / size) ** 2);
			this.humFrames.push(p);
		}
	}

	/**
	 * Narrow tones that stay at one frequency, such as a whine or whistle: how loud, how far above the sound
	 * around them, and in how much of the video.
	 */
	findTones(hum) {
		const { humFrames: frames, fineSize, rate } = this;
		if (frames.length < 6) return [];
		const step = rate / fineSize;
		const bins = fineSize / 2;
		const seen = new Uint16Array(bins);
		const from = Math.ceil(35 / step);
		const height = (p, k) => {
			let s = 0;
			for (let d = 5; d <= 12; d++) s += (p[k - d] ?? p[k + d]) + (p[k + d] ?? p[k - d]);
			return p[k] - s / 16;
		};
		for (const p of frames) {
			for (let k = from; k < bins - 1; k++) {
				if (p[k] > -95 && p[k] >= p[k - 1] && p[k] > p[k + 1] && height(p, k) > 10) seen[k]++;
			}
		}
		const share = k => (seen[k - 1] + seen[k] + seen[k + 1]) / frames.length;
		const tones = [];
		for (let k = from; k < bins - 1; k++) {
			if (share(k) < 0.4 || share(k) < share(k - 1) || share(k) <= share(k + 1)) continue;
			const levels = [];
			const heights = [];
			const places = [];
			for (const p of frames) {
				let best = k - 1;
				for (const j of [k, k + 1]) if (p[j] > p[best]) best = j;
				const h = height(p, best);
				if (h <= 10) continue;
				levels.push(p[best]);
				heights.push(h);
				const [a, b, c] = [p[best - 1], p[best], p[best + 1]];
				places.push(best + (a - c) / (2 * (a - 2 * b + c) || 1));
			}
			const hz = middle(places) * step;
			const order = hum ? Math.round(hz / hum.hz) : 0;
			const fromHum = !!order && order <= 20 && Math.abs(hz - order * hum.hz) < Math.max(1.5 + order * 0.2, hz < 400 ? 6 : 0);
			tones.push({ hz, level: middle(levels), height: middle(heights), share: Math.min(1, share(k)), fromHum });
		}
		return tones.sort((x, y) => y.share * y.height - x.share * x.height).slice(0, 12);
	}

	/** How fast sound dies away after each stop, in a few frequency ranges. */
	measureFade(mono, rate, time) {
		const hop = Math.round(rate * 0.01);
		for (const [low, high] of [[400, 1000], [1000, 2500], [2500, 5000]]) {
			if (high > rate * 0.45) continue;
			const a = Math.exp(-2 * Math.PI * low / rate);
			const b = 1 - Math.exp(-2 * Math.PI * high / rate);
			let x1 = 0; let hp = 0; let lp = 0; let lp2 = 0; let e = 0;
			const levels = [];
			for (let i = 0; i < mono.length; i++) {
				hp = a * (hp + mono[i] - x1);
				x1 = mono[i];
				lp += (hp - lp) * b;
				lp2 += (lp - lp2) * b;
				e += lp2 * lp2;
				if ((i + 1) % hop === 0) { levels.push(dB(e / hop)); e = 0; }
			}
			const soft = levels.map((_, i) => (levels[Math.max(0, i - 1)] + levels[i] + levels[Math.min(levels.length - 1, i + 1)]) / 3);
			let start = 0;
			for (let i = 1; i <= soft.length; i++) {
				if (i < soft.length && soft[i] < soft[i - 1] - 0.05) continue;
				const length = i - 1 - start;
				const drop = soft[start] - soft[i - 1];
				if (length >= 8 && drop >= 10 && soft[start] > -60) {
					// Steepness of the lower part, after the voice itself has stopped
					const from = start + Math.floor(length * 0.35);
					const slope = (soft[from] - soft[i - 1]) / ((i - 1 - from) * 0.01);
					if (slope > 0) this.fades.push(60 / slope);
				}
				start = i;
			}
		}
		let e = 0;
		let lowest = Infinity;
		const step = Math.round(rate * 0.1);
		for (let i = 0; i < mono.length; i++) {
			e += mono[i] ** 2;
			if ((i + 1) % step === 0) {
				const level = dB(e / step);
				this.loudness.push(level);
				if (level < lowest) lowest = level;
				e = 0;
			}
		}
		if (lowest < Infinity) this.quiet.push({ time, level: lowest });
	}

	findHum() {
		const { humFrames, humBins, rate } = this;
		if (humFrames.length < 3) return null;
		const steady = new Float64Array(humBins);
		for (let k = 0; k < humBins; k++) {
			const a = Float64Array.from(humFrames, f => f[k]).sort();
			steady[k] = a[Math.floor(a.length * 0.2)];
		}
		const step = rate / this.fineSize;
		/** Height of a steady tone near hz above its surroundings, with its exact frequency. */
		const tone = (hz, reach) => {
			let best = -1;
			for (let k = Math.max(2, Math.ceil((hz - reach) / step)); k <= (hz + reach) / step && k < humBins - 1; k++) {
				if (steady[k] >= steady[k - 1] && steady[k] >= steady[k + 1] && (best < 0 || steady[k] > steady[best])) best = k;
			}
			if (best < 0) return null;
			const around = [];
			for (const s of [-1, 1]) {
				for (let d = 10; d <= 24; d += step) {
					const k = Math.round(best + s * d / step);
					if (k > 1 && k < humBins) around.push(steady[k]);
				}
			}
			const [a, b, c] = [steady[best - 1], steady[best], steady[best + 1]];
			const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
			return { hz: (best + shift) * step, height: b - middle(around), level: b };
		};
		let found = null;
		for (const mains of [50, 60]) {
			const base = [];
			for (let h = 1; h <= 8; h++) {
				const t = tone(mains * h, 0.8 * h + 1);
				if (t && t.height > 9 && t.level > -95) base.push({ ...t, h });
			}
			if (!base.length || (base.length < 2 && base[0].height < 14) || !base.some(t => t.h <= 2)) continue;
			// The highest clear overtone tells the base frequency most exactly
			const top = base.reduce((x, y) => (y.h * Math.min(y.height, 20) > x.h * Math.min(x.height, 20) ? y : x));
			const f0 = top.hz / top.h;
			const tones = [];
			for (let h = 1; f0 * h < HUM_TOP; h++) {
				const t = tone(f0 * h, 2);
				if (t && t.height > 7 && t.level > -100) tones.push(t);
				else if (h <= 6) tones.push({ hz: f0 * h, height: 0, level: -200 }); // May be hidden under voices
			}
			const score = tones.reduce((s, t) => s + t.height, 0);
			if (tones.length && (!found || score > found.score)) {
				found = { hz: f0, mains, score, clear: tones.filter(t => t.height > 7).length, level: Math.max(...tones.map(t => t.level)), tones: tones.map(t => t.hz) };
			}
		}
		return found;
	}

	finish() {
		const { rate, size, bins, channels } = this;
		const hum = this.findHum();
		const noise = this.counts.map((counts, c) => {
			const levels = new Float32Array(bins);
			if (this.seen[c] < 20) return levels;
			// The level that the sound at this frequency hardly ever drops below, corrected to the noise's average
			const wanted = this.seen[c] * 0.06;
			for (let k = 0; k < bins; k++) {
				let n = 0;
				let l = 0;
				while (l < LEVELS - 1 && n + counts[k * LEVELS + l] < wanted) n += counts[k * LEVELS + l++];
				const into = (wanted - n) / Math.max(1, counts[k * LEVELS + l]);
				levels[k] = l === 0 ? 0 : 10 ** (((l + into) * 1.5 - 124 + BIAS) / 10);
			}
			// Hum is cut separately, so its surroundings count here and not the hum itself
			for (const f of hum?.tones ?? []) {
				const at = f * size / rate;
				const [from, to] = [Math.max(1, Math.floor(at - 2)), Math.min(bins - 2, Math.ceil(at + 2))];
				const near = Math.min(levels[Math.max(0, from - 1)], levels[to + 1]);
				for (let k = from; k <= to; k++) levels[k] = Math.min(levels[k], near);
			}
			return levels;
		});
		// Level that each frequency reaches in the loud moments
		const busy = this.counts.map((counts, c) => Float32Array.from({ length: bins }, (_, k) => {
			let n = 0;
			let l = LEVELS - 1;
			while (l > 0 && (n += counts[k * LEVELS + l]) < this.seen[c] * 0.1) l--;
			return l ? 10 ** (((l + 0.5) * 1.5 - 124) / 10) : 0;
		}));
		const average = new Float64Array(CELLS);
		for (const column of this.columns) for (let i = 0; i < CELLS; i++) average[i] += column[i] / this.columns.length;

		const sorted = Float64Array.from(this.loudness).sort();
		const loud = sorted[Math.floor(sorted.length * 0.9)] ?? -120;
		// Energy in the window turned back into an ordinary level
		const tones = this.findTones(hum);
		// Without the narrow tones, so that a whine isn't taken for noise. Cleaning uses the full levels.
		const rest = noise.map((levels) => {
			const copy = levels.slice();
			for (const { hz } of tones) {
				const at = hz * size / rate;
				const [from, to] = [Math.max(1, Math.floor(at - 2)), Math.min(bins - 2, Math.ceil(at + 2))];
				const near = Math.min(copy[Math.max(0, from - 1)], copy[to + 1]);
				for (let k = from; k <= to; k++) copy[k] = Math.min(copy[k], near);
			}
			return copy;
		});
		const total = levels => levels.map(x => x.reduce((s, v) => s + v, 0) * 2 / (size * size / 2));
		// Steady noise can't be louder than the quietest moments. If it seems so, it is part of the sound itself.
		const quietest = (sorted[Math.floor(sorted.length * 0.03)] ?? -150) + 3;
		for (const set of [noise, rest]) {
			const over = dB(Math.max(...total(set))) - quietest;
			if (over > 0) for (const levels of set) for (let k = 0; k < bins; k++) levels[k] *= 10 ** (-over / 10);
		}
		const perChannel = total(rest);
		const noiseLevel = dB(Math.max(...perChannel));
		/** Level of the loudest channel in each octave. */
		const byOctave = levels => OCTAVES.map(([from, to]) => {
			const [a, b] = [Math.max(1, Math.round(from * size / rate)), Math.round(to * size / rate)];
			return Math.max(...levels.map((x) => { let s = 0; for (let k = a; k < Math.max(b, a + 1) && k < bins; k++) s += x[k]; return dB(s * 2 / (size * size / 2)); }));
		});
		const fades = Float64Array.from(this.fades).sort();
		let fadeTime = fades.length >= 6 ? Math.min(1.5, Math.max(0.2, fades[Math.floor(fades.length * 0.35)])) : null;
		// In rooms with a long echo the next word comes before the fade is over, which makes it look shorter
		if (fadeTime > 0.37) fadeTime = Math.min(1.3, 0.4 + (fadeTime - 0.37) * 3);
		let top = CELLS - 1;
		const most = Math.max(...average);
		while (top > 0 && dB(average[top]) < Math.max(-95, dB(most) - 75)) top--;
		const tenths = Array.from({ length: 10 }, (_, i) => {
			const part = this.quiet.slice(Math.floor(i * this.quiet.length / 10), Math.floor((i + 1) * this.quiet.length / 10));
			return part.length ? part.reduce((x, y) => (y.level < x.level ? y : x)) : null;
		}).filter(Boolean);
		const [ll, rr, lr] = this.sides;
		return {
			octaves: { quiet: byOctave(rest), loud: byOctave(busy) },
			noisePerChannel: perChannel.map(dB), tones, tenths, clips: this.clips,
			typical: sorted[sorted.length >> 1] ?? -150, quietest: sorted[Math.floor(sorted.length * 0.03)] ?? -150,
			sides: channels > 1 && ll + rr > 0 ? { difference: dB(ll) - dB(rr), likeness: lr / Math.sqrt(ll * rr + 1e-20) } : null,
			sampleRate: rate, channels, noise, hum, fadeTime, fades: fades.length,
			loud, noiseLevel, peak: dB(this.peak ** 2), highest: cellHz(top),
			average: Float32Array.from(average, dB), columns: this.columns.map(c => Float32Array.from(c, dB)),
		};
	}
}

/**
 * Runs the check on a track. read(from, to) gives the decoded sound of a stretch as
 * { data (interleaved), channels, sampleRate } pieces.
 */
export const analyzeSound = async (read, duration, { onProgress, isCancelled } = {}) => {
	const whole = duration <= 60;
	const step = duration / COLUMNS;
	let check = null;
	for (let i = 0; i < COLUMNS; i++) {
		if (isCancelled?.()) return null;
		const from = whole ? i * step : (i + 0.5) * step - PIECE / 2;
		// Short videos: each stretch also reaches a bit into the next, so that short columns still hold enough
		const to = from + (whole ? Math.max(step, 0.45) : PIECE);
		const stretch = await read(Math.max(0, from), Math.min(duration, to));
		if (stretch) {
			check ??= new SoundCheck(stretch.sampleRate, stretch.channels);
			if (stretch.channels === check.channels && stretch.sampleRate === check.rate) check.add(stretch.data, Math.max(0, from));
		}
		onProgress?.((i + 1) / COLUMNS);
	}
	return check?.finish() ?? null;
};
