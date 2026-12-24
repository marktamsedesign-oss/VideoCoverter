// Fast Fourier transform for power-of-two sizes, in place on separate real and imaginary arrays.
export class FFT {
	constructor(size) {
		this.size = size;
		const bits = Math.log2(size);
		// Pairs of positions to swap first
		const swaps = [];
		for (let i = 0; i < size; i++) {
			let r = 0;
			for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
			if (r > i) swaps.push(i, r);
		}
		this.swaps = Uint32Array.from(swaps);
		// Rotation factors of each round, side by side. Each round does the work of two simple ones.
		this.rounds = [];
		for (let h = bits % 2 ? 2 : 1; h < size; h *= 4) {
			const w = new Float64Array(6 * h);
			for (let k = 0; k < h; k++) {
				[2, 1, 3].forEach((m, j) => {
					w[6 * k + 2 * j] = Math.cos(2 * Math.PI * m * k / (4 * h));
					w[6 * k + 2 * j + 1] = -Math.sin(2 * Math.PI * m * k / (4 * h));
				});
			}
			this.rounds.push({ h, w });
		}
		this.odd = bits % 2 === 1;
	}

	forward(re, im) {
		const { size, swaps } = this;
		for (let s = 0; s < swaps.length; s += 2) {
			const i = swaps[s];
			const j = swaps[s + 1];
			let t = re[i]; re[i] = re[j]; re[j] = t;
			t = im[i]; im[i] = im[j]; im[j] = t;
		}
		if (this.odd) {
			for (let i = 0; i < size; i += 2) {
				const xr = re[i + 1];
				const xi = im[i + 1];
				re[i + 1] = re[i] - xr;
				im[i + 1] = im[i] - xi;
				re[i] += xr;
				im[i] += xi;
			}
		}
		for (const { h, w } of this.rounds) {
			for (let start = 0; start < size; start += 4 * h) {
				for (let k = 0, q = 0; k < h; k++, q += 6) {
					const i0 = start + k;
					const i1 = i0 + h;
					const i2 = i1 + h;
					const i3 = i2 + h;
					const r1 = re[i1] * w[q] - im[i1] * w[q + 1];
					const m1 = re[i1] * w[q + 1] + im[i1] * w[q];
					const r2 = re[i2] * w[q + 2] - im[i2] * w[q + 3];
					const m2 = re[i2] * w[q + 3] + im[i2] * w[q + 2];
					const r3 = re[i3] * w[q + 4] - im[i3] * w[q + 5];
					const m3 = re[i3] * w[q + 5] + im[i3] * w[q + 4];
					const ar = re[i0] + r1;
					const ai = im[i0] + m1;
					const br = re[i0] - r1;
					const bi = im[i0] - m1;
					const cr = r2 + r3;
					const ci = m2 + m3;
					const dr = r2 - r3;
					const di = m2 - m3;
					re[i0] = ar + cr;
					im[i0] = ai + ci;
					re[i2] = ar - cr;
					im[i2] = ai - ci;
					re[i1] = br + di;
					im[i1] = bi - dr;
					re[i3] = br - di;
					im[i3] = bi + dr;
				}
			}
		}
	}

	/** Without the division by size. */
	inverse(re, im) {
		this.forward(im, re);
	}
}

/** Square root of a Hann window: used before and after a change, the pieces add up smoothly. */
export const rootHann = size => Float64Array.from({ length: size }, (_, i) => Math.sin(Math.PI * i / size));
export const hann = size => Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
