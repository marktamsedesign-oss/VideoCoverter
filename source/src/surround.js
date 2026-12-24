// Surround effect for two speakers.
//
// Everything is worked out as a middle (what both speakers share) and a side (what makes them differ).
// The middle is exactly the one of the plain stereo mix, so speech keeps its place and level, and a TV
// that adds both speakers together to mono gets the plain sound back. Only the side is made bigger:
//  - what already differs between left and right is widened, above the bass
//  - rear channels of 5.1/7.1 are spread out to the sides instead of being folded into the front
//  - sound with little or no width of its own (mono) gets a spread-out copy of itself as side

import { getMatrix } from './audio.js';
import { Limiter } from './limiter.js';

const H = Math.SQRT1_2;
/** Input channels by count: front left/right, and rear pairs as [left, right]. */
const FRONT = n => (n === 1 ? [0, 0] : [0, 1]);
const REAR = { 4: [[2, 3]], 5: [[3, 4]], 6: [[4, 5]], 7: [[4, 4], [5, 6]], 8: [[4, 5], [6, 7]] };

/** Smears a sound over a few hundredths of a second without changing its tone, so it has no direction. */
class Spreader {
	constructor(sampleRate) {
		const samples = ms => Math.max(1, Math.round(ms * sampleRate / 1000));
		this.delay = new Float32Array(samples(9));
		this.pos = 0;
		this.stages = [1.7, 4.1, 7.3, 11.9].map(ms => ({ buffer: new Float32Array(samples(ms)), pos: 0 }));
	}

	next(x) {
		let y = this.delay[this.pos];
		this.delay[this.pos] = x;
		if (++this.pos === this.delay.length) this.pos = 0;
		for (const s of this.stages) {
			const old = s.buffer[s.pos];
			const v = y + 0.6 * old;
			s.buffer[s.pos] = v;
			if (++s.pos === s.buffer.length) s.pos = 0;
			y = old - 0.6 * v;
		}
		return y;
	}
}

export class SurroundEffect {
	/** strength: 0 (plain stereo) to 1 */
	constructor({ sampleRate, channels, strength }) {
		this.channels = channels;
		this.sampleRate = sampleRate;
		this.strength = strength;
		this.matrix = getMatrix(channels, false);
		this.front = FRONT(channels);
		this.rear = REAR[channels] ?? [];
		this.spreader = new Spreader(sampleRate);
		this.limiter = new Limiter(sampleRate);
		this.lowPass = 1 - Math.exp(-2 * Math.PI * 220 / sampleRate);
		this.lowSide = 0;
		this.lowSpread = 0;
		// How wide the sound already is, followed over about half a second
		this.follow = 1 - Math.exp(-1 / (0.5 * sampleRate));
		this.midPower = 1e-9;
		this.sidePower = 0;
		// Less of the 1.8 kHz area in the spread copy, where speech gets its clarity
		const w = 2 * Math.PI * 1800 / sampleRate;
		const a = 10 ** (-6 / 40);
		const alpha = Math.sin(w) / 1.4;
		const a0 = 1 + alpha / a;
		this.eq = [(1 + alpha * a) / a0, -2 * Math.cos(w) / a0, (1 - alpha * a) / a0, -2 * Math.cos(w) / a0, (1 - alpha / a) / a0];
		this.x1 = this.x2 = this.y1 = this.y2 = 0;
	}

	/** Interleaved input to interleaved stereo with volumes and peak protection. */
	process(input, gains) {
		const out = this.mix(input);
		for (let i = 0; i < out.length; i += 2) this.limiter.next(out[i] * gains.left, out[i + 1] * gains.right, out, i);
		return out;
	}

	/** Only the effect. Keeps its state, so feed blocks in order. */
	mix(input) {
		const { channels, matrix, front, rear, strength, eq } = this;
		const frames = Math.floor(input.length / channels);
		const out = new Float32Array(frames * 2);
		for (let f = 0; f < frames; f++) {
			const at = f * channels;
			let left = 0;
			let right = 0;
			for (let c = 0; c < channels; c++) {
				left += input[at + c] * matrix[c][0];
				right += input[at + c] * matrix[c][1];
			}
			const mid = (left + right) / 2;
			const side = (left - right) / 2;
			const frontMid = (input[at + front[0]] + input[at + front[1]]) / 2;
			const frontSide = (input[at + front[0]] - input[at + front[1]]) / 2;
			let rearMid = 0;
			let rearSide = 0;
			for (const [l, r] of rear) {
				rearMid += H * (input[at + l] + input[at + r]) / 2;
				rearSide += H * (input[at + l] - input[at + r]) / 2;
			}

			this.midPower += (mid * mid - this.midPower) * this.follow;
			this.sidePower += (side * side + rearMid * rearMid - this.sidePower) * this.follow;
			const width = Math.sqrt(this.sidePower / (this.midPower + 1e-9));
			const narrow = Math.max(0, 1 - width / 0.4); // 1 for mono, 0 for normal stereo
			const room = Math.min(1, Math.max(0, 1.3 - width)); // Leaves very wide sound alone

			const wider = 0.9 * room * frontSide + 1.2 * rearSide;
			this.lowSide += (wider - this.lowSide) * this.lowPass;

			const toSpread = 1.1 * rearMid + 0.8 * narrow * frontMid;
			this.lowSpread += (toSpread - this.lowSpread) * this.lowPass;
			const x = this.spreader.next(toSpread - this.lowSpread);
			const y = eq[0] * x + eq[1] * this.x1 + eq[2] * this.x2 - eq[3] * this.y1 - eq[4] * this.y2;
			this.x2 = this.x1;
			this.x1 = x;
			this.y2 = this.y1;
			this.y1 = y;

			const newSide = side + strength * (wider - this.lowSide + y);
			out[f * 2] = mid + newSide;
			out[f * 2 + 1] = mid - newSide;
		}
		return out;
	}
}
