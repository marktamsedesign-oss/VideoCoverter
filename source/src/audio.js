// Mixing of any channel layout down to left/right, with separate volumes.

const H = Math.SQRT1_2;

/**
 * How much of each input channel goes to left and right, by channel count.
 * Orders are the usual film/WAVE orders (L R C LFE back side).
 */
const LAYOUTS = {
	1: [[1, 1]],
	2: [[1, 0], [0, 1]],
	3: [[1, 0], [0, 1], [H, H]],
	4: [[1, 0], [0, 1], [H, 0], [0, H]],
	5: [[1, 0], [0, 1], [H, H], [H, 0], [0, H]],
	6: [[1, 0], [0, 1], [H, H], [0, 0], [H, 0], [0, H]],
	7: [[1, 0], [0, 1], [H, H], [0, 0], [H / 2, H / 2], [H, 0], [0, H]],
	8: [[1, 0], [0, 1], [H, H], [0, 0], [H, 0], [0, H], [H, 0], [0, H]],
};

/** Leaves quiet and normal sound untouched, and rounds off peaks so they don't crackle. */
export const softLimit = (x) => {
	const a = Math.abs(x);
	if (a <= 0.85) return x;
	return Math.sign(x) * (0.85 + 0.15 * Math.tanh((a - 0.85) / 0.15));
};

/** Mix matrix for a channel count: rows of [toLeft, toRight]. */
export const getMatrix = (channels, sameBothSides) => {
	const base = LAYOUTS[channels]
		?? Array.from({ length: channels }, (_, i) => (i === 0 ? [1, 0] : i === 1 ? [0, 1] : [0, 0]));
	if (!sameBothSides) return base;
	return base.map(([l, r]) => (channels === 1 ? [1, 1] : [(l + r) / 2, (l + r) / 2]));
};

/**
 * @param input interleaved samples
 * @param gains {left, right}, 1 = unchanged
 * @param protect round off peaks
 * @returns interleaved stereo
 */
export const mixToStereo = (input, channels, sameBothSides, gains, protect = true) => {
	const matrix = getMatrix(channels, sameBothSides);
	const frames = Math.floor(input.length / channels);
	const out = new Float32Array(frames * 2);
	for (let f = 0; f < frames; f++) {
		let l = 0;
		let r = 0;
		for (let c = 0; c < channels; c++) {
			const s = input[f * channels + c];
			l += s * matrix[c][0];
			r += s * matrix[c][1];
		}
		out[f * 2] = protect ? softLimit(l * gains.left) : l * gains.left;
		out[f * 2 + 1] = protect ? softLimit(r * gains.right) : r * gains.right;
	}
	return out;
};
