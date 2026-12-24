// Plays a half-minute sample with exactly the changes that the conversion makes. When a setting changes, it
// carries on from the same place with the new sound.
import { AudioSampleSink } from 'mediabunny';
import { samplesOf } from './convert.js';
import { SoundChain } from './chain.js';

export const SAMPLE_LENGTH = 30;
const WARM_UP = 1.5; // Sound run through the tools before it is heard, so that they have settled
const AHEAD = 1.2;
const FADE = 0.03;

export class SamplePlayer {
	/** Make it inside the tap, or phones stay silent. onEnd(error?) */
	constructor({ track, from, getSettings, getAnalysis, onEnd }) {
		Object.assign(this, { track, from, getSettings, getAnalysis, onEnd });
		this.context = new AudioContext();
		this.analyser = this.context.createAnalyser();
		this.analyser.fftSize = 8192;
		this.analyser.smoothingTimeConstant = 0.75;
		this.analyser.connect(this.context.destination);
		this.blocks = [];
		this.decoded = false;
		this.zero = null; // Clock time of time 0 of the video
		this.run = 0;
		this.voice = null;
		void this.decode();
		void this.play();
	}

	async decode() {
		try {
			const sink = new AudioSampleSink(this.track);
			for await (const sample of sink.samples(Math.max(0, this.from - WARM_UP), this.from + SAMPLE_LENGTH)) {
				if (this.stopped) { sample.close(); return; }
				this.blocks.push({ data: samplesOf(sample), channels: sample.numberOfChannels, sampleRate: sample.sampleRate, time: sample.timestamp, end: sample.timestamp + sample.duration });
				sample.close();
			}
		} catch (e) {
			this.error = e;
		}
		this.decoded = true;
	}

	/** Video time that is heard now. */
	get time() {
		return this.zero === null ? this.from : this.context.currentTime - this.zero;
	}

	/** Starts, or changes over to the current settings. */
	async play() {
		const me = ++this.run;
		const { context } = this;
		const wait = seconds => new Promise(r => setTimeout(r, seconds * 1000));
		const settings = { ...this.getSettings() };
		const change = this.zero === null ? this.from : this.time + 0.15;
		const output = context.createGain();
		output.connect(this.analyser);
		let chain = null;
		let index = 0;
		let heard = false;
		let skip = 0;
		while (index < this.blocks.length && this.blocks[index].end < change - WARM_UP) index++;
		for (;;) {
			if (me !== this.run || this.stopped) return;
			if (index >= this.blocks.length) {
				if (this.decoded) break;
				await wait(0.02);
				continue;
			}
			const block = this.blocks[index];
			if (heard && block.time - this.time > AHEAD) {
				await wait(0.1);
				continue;
			}
			index++;
			const { channels, sampleRate } = block;
			if (chain?.channels !== channels || chain.sampleRate !== sampleRate) {
				chain = new SoundChain({ channels, sampleRate, settings, analysis: this.getAnalysis() });
				skip = chain.latency;
			}
			let sound = chain.process(block.data.slice());
			let time = block.time - chain.latency / sampleRate;
			const cut = Math.min(skip, sound.length / 2);
			skip -= cut;
			sound = sound.subarray(cut * 2);
			time += cut / sampleRate;
			if (time + sound.length / 2 / sampleRate <= change || !sound.length) continue;
			this.zero ??= context.currentTime + 0.1 - time;
			if (!heard) {
				heard = true;
				const at = Math.max(context.currentTime, this.zero + Math.max(time, change));
				output.gain.setValueAtTime(this.voice ? 0 : 1, 0);
				if (this.voice) {
					output.gain.setValueAtTime(0, at);
					output.gain.linearRampToValueAtTime(1, at + FADE);
					this.voice.output.gain.setValueAtTime(1, at);
					this.voice.output.gain.linearRampToValueAtTime(0, at + FADE);
					for (const n of this.voice.nodes) n.stop(at + FADE);
				}
				this.voice = { output, nodes: [] };
			}
			const frames = sound.length / 2;
			const buffer = context.createBuffer(2, frames, sampleRate);
			for (const c of [0, 1]) {
				const channel = buffer.getChannelData(c);
				for (let i = 0; i < frames; i++) channel[i] = sound[i * 2 + c];
			}
			const at = this.zero + time;
			const late = context.currentTime - at;
			if (late >= buffer.duration) continue;
			const node = context.createBufferSource();
			node.buffer = buffer;
			node.connect(output);
			if (late > 0) node.start(context.currentTime, late); else node.start(at);
			this.voice.nodes.push(node);
			node.onended = () => { const list = this.voice?.nodes; const i = list?.indexOf(node) ?? -1; if (i >= 0) list.splice(i, 1); };
		}
		if (!heard && this.zero === null) {
			this.finish(this.error ?? new Error('No sound at that point'));
			return;
		}
		const end = this.blocks.at(-1)?.end ?? 0;
		await wait(Math.max(0, end - this.time) + 0.2);
		if (me === this.run) this.finish();
	}

	finish(error) {
		if (this.stopped) return;
		this.stop();
		this.onEnd(error);
	}

	stop() {
		if (this.stopped) return;
		this.stopped = true;
		this.run++;
		this.blocks = [];
		void this.context.close();
	}
}
