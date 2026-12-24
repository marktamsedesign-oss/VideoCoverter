/** Lowers both speakers together, a moment before a peak would crackle. Never lets one through. */
export class Limiter {
	constructor(sampleRate, ceiling = 0.95) {
		this.size = Math.max(2, Math.round(sampleRate * 0.003));
		this.ceiling = ceiling;
		this.release = 1 - Math.exp(-1 / (0.15 * sampleRate));
		this.left = new Float32Array(this.size);
		this.right = new Float32Array(this.size);
		this.gains = new Float64Array(this.size).fill(1);
		this.sum = this.size;
		this.pos = 0;
		this.gain = 1;
		// Queue of the lowest wanted gains among the samples still waiting in the delay
		this.queueGain = new Float64Array(this.size + 2);
		this.queueTime = new Float64Array(this.size + 2);
		this.head = 0;
		this.count = 0;
		this.time = 0;
	}

	/** Puts the sample from `size` samples ago into out[at], out[at + 1]. */
	next(l, r, out, at) {
		const peak = Math.max(Math.abs(l), Math.abs(r));
		const wanted = peak > this.ceiling ? this.ceiling / peak : 1;
		const { queueGain, queueTime } = this;
		const length = queueGain.length;
		while (this.count && queueGain[(this.head + this.count - 1) % length] >= wanted) this.count--;
		const tail = (this.head + this.count++) % length;
		queueGain[tail] = wanted;
		queueTime[tail] = this.time;
		if (queueTime[this.head] < this.time - this.size) {
			this.head = (this.head + 1) % length;
			this.count--;
		}
		this.time++;
		this.gain = Math.min(queueGain[this.head], this.gain + (1 - this.gain) * this.release);
		const p = this.pos;
		this.sum += this.gain - this.gains[p];
		this.gains[p] = this.gain;
		const gain = Math.min(1, this.sum / this.size);
		out[at] = this.left[p] * gain;
		out[at + 1] = this.right[p] * gain;
		this.left[p] = l;
		this.right[p] = r;
		if (++this.pos === this.size) this.pos = 0;
	}
}
