// Second-order filters (formulas from the well-known Audio EQ Cookbook) and the tone sliders.

export class Biquad {
	constructor([b0, b1, b2, a0, a1, a2], channels) {
		this.c = [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
		this.z1 = new Float64Array(channels);
		this.z2 = new Float64Array(channels);
	}

	/** In place on interleaved sound. */
	process(data, channels) {
		const [b0, b1, b2, a1, a2] = this.c;
		for (let c = 0; c < channels; c++) {
			let z1 = this.z1[c];
			let z2 = this.z2[c];
			for (let i = c; i < data.length; i += channels) {
				const x = data[i];
				const y = b0 * x + z1;
				z1 = b1 * x - a1 * y + z2;
				z2 = b2 * x - a2 * y;
				data[i] = y;
			}
			this.z1[c] = z1;
			this.z2[c] = z2;
		}
	}
}

const angle = (f, rate) => 2 * Math.PI * f / rate;
export const notch = (f, width, rate) => {
	const w = angle(f, rate);
	const alpha = Math.sin(w) / (2 * (f / width));
	return [1, -2 * Math.cos(w), 1, 1 + alpha, -2 * Math.cos(w), 1 - alpha];
};
const peak = (f, q, dB, rate) => {
	const w = angle(f, rate);
	const a = 10 ** (dB / 40);
	const alpha = Math.sin(w) / (2 * q);
	return [1 + alpha * a, -2 * Math.cos(w), 1 - alpha * a, 1 + alpha / a, -2 * Math.cos(w), 1 - alpha / a];
};
const shelf = (f, dB, rate, high) => {
	const w = angle(f, rate);
	const a = 10 ** (dB / 40);
	const s = high ? -1 : 1;
	const cos = Math.cos(w);
	const k = 2 * Math.sqrt(a) * Math.sin(w) / Math.SQRT2;
	return [
		a * ((a + 1) - s * (a - 1) * cos + k), 2 * s * a * ((a - 1) - s * (a + 1) * cos), a * ((a + 1) - s * (a - 1) * cos - k),
		(a + 1) + s * (a - 1) * cos + k, -2 * s * ((a - 1) + s * (a + 1) * cos), (a + 1) + s * (a - 1) * cos - k,
	];
};

/** The tone sliders, low to high. */
export const BANDS = [
	{ name: 'Deep bass', hz: 60, type: 'low' },
	{ name: 'Bass', hz: 170, q: 0.9 },
	{ name: 'Warmth', hz: 500, q: 0.9 },
	{ name: 'Voices', hz: 1800, q: 0.8 },
	{ name: 'Detail', hz: 5000, q: 0.9 },
	{ name: 'Treble', hz: 11000, type: 'high' },
];

/** Filters for the sliders that aren't at zero. */
export const toneFilters = (tone, rate, channels) => BANDS.flatMap((band, i) => {
	const dB = tone?.[i] ?? 0;
	if (!dB || band.hz >= rate * 0.45) return [];
	const design = band.type ? shelf(band.hz, dB, rate, band.type === 'high') : peak(band.hz, band.q, dB, rate);
	return [new Biquad(design, channels)];
});
