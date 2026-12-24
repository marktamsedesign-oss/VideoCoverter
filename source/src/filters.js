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

const pass = (f, q, rate, high) => {
	const w = angle(f, rate);
	const cos = Math.cos(w);
	const alpha = Math.sin(w) / (2 * q);
	const b = high ? (1 + cos) / 2 : (1 - cos) / 2;
	return [b, high ? -2 * b : 2 * b, b, 1 + alpha, -2 * cos, 1 - alpha];
};
export const LOWEST_CUT = 20;
export const HIGHEST_CUT = 20000;
/**
 * Takes out everything between two frequencies (Butterworth band-stop, or a high- or low-pass when the range
 * reaches the end of hearing). The edges themselves are down by 3 dB.
 */
export const cutDesigns = (from, to, rate) => {
	const top = rate * 0.49;
	if (from >= top) return [];
	if (from <= LOWEST_CUT) return [0.5412, 1.3066].map(q => pass(Math.min(to, top), q, rate, true));
	if (to >= Math.min(HIGHEST_CUT, top)) return [0.5412, 1.3066].map(q => pass(from, q, rate, false));
	const a = Math.tan(Math.PI * from / rate);
	const b = Math.tan(Math.PI * to / rate);
	const middle2 = a * b;
	const width = b - a;
	const order = to / from < 1.06 ? 2 : 4;
	const designs = [];
	for (let k = 0; k < order / 2; k++) {
		// Pole of the low-pass model, moved to both sides of the range: s^2 - (width / p) s + middle2 = 0
		const t = Math.PI * (2 * k + 1) / (2 * order) + Math.PI / 2;
		const hr = width * Math.cos(t) / 2;
		const hi = -width * Math.sin(t) / 2;
		const dr = hr * hr - hi * hi - middle2;
		const di = 2 * hr * hi;
		const m = Math.sqrt(Math.hypot(dr, di));
		const angleOf = Math.atan2(di, dr) / 2;
		for (const s of [1, -1]) {
			const pr = hr + s * m * Math.cos(angleOf);
			const pi = hi + s * m * Math.sin(angleOf);
			const c1 = -2 * pr;
			const c0 = pr * pr + pi * pi;
			// Unchanged at 0 Hz in each part, and so in the whole
			const gain = c0 / middle2;
			designs.push([gain * (1 + middle2), gain * 2 * (middle2 - 1), gain * (1 + middle2), 1 + c1 + c0, 2 * (c0 - 1), 1 - c1 + c0]);
		}
	}
	return designs;
};
export const cutFilters = (cuts, rate, channels) => (cuts ?? []).flatMap(c => cutDesigns(c.from, c.to, rate).map(d => new Biquad(d, channels)));

/** Change in dB that a list of designs makes at one frequency. */
export const responseAt = (designs, hz, rate) => {
	const w = angle(hz, rate);
	let total = 0;
	for (const [b0, b1, b2, a0, a1, a2] of designs) {
		const size = (x, y, z) => Math.hypot(x + y * Math.cos(w) + z * Math.cos(2 * w), y * Math.sin(w) + z * Math.sin(2 * w));
		total += 20 * Math.log10((size(b0, b1, b2) + 1e-12) / size(a0, a1, a2));
	}
	return total;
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
