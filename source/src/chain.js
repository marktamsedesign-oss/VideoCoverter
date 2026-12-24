// Everything that happens to the sound, in order:
// noise and echo removal -> stereo mix or surround effect -> cut frequencies and tone -> volumes -> peak protection.
import { mixToStereo } from './audio.js';
import { Cleaner } from './clean.js';
import { cutFilters, toneFilters } from './filters.js';
import { Limiter } from './limiter.js';
import { SurroundEffect } from './surround.js';

const FULL = { left: 1, right: 1 };
export const hasEdits = s => !!(s.noise || s.echo || s.cuts?.length || s.tone?.some(Boolean));

export class SoundChain {
	constructor({ sampleRate, channels, settings, analysis }) {
		this.sampleRate = sampleRate;
		this.channels = channels;
		this.settings = settings;
		this.plain = settings.sound !== 'wide' && !hasEdits(settings);
		this.latency = 0;
		if (this.plain) return;
		if (settings.noise || settings.echo) {
			this.cleaner = new Cleaner({ sampleRate, channels, noise: settings.noise || 0, echo: settings.echo || 0, analysis });
			this.latency += this.cleaner.latency;
		}
		if (settings.sound === 'wide') this.effect = new SurroundEffect({ sampleRate, channels, strength: settings.strength });
		this.tone = [...cutFilters(settings.cuts, sampleRate, 2), ...toneFilters(settings.tone, sampleRate, 2)];
		this.limiter = new Limiter(sampleRate);
		this.latency += this.limiter.size;
	}

	/** Interleaved sound in (may be changed), interleaved stereo out, `latency` samples late. */
	process(data) {
		const { settings } = this;
		const same = settings.sound === 'same';
		if (this.plain) return mixToStereo(data, this.channels, same, settings);
		this.cleaner?.process(data);
		const out = this.effect ? this.effect.mix(data) : mixToStereo(data, this.channels, same, FULL, false);
		for (const f of this.tone) f.process(out, 2);
		for (let i = 0; i < out.length; i += 2) this.limiter.next(out[i] * settings.left, out[i + 1] * settings.right, out, i);
		return out;
	}
}
