// Speed of the sound tools alone, as times real time.
import { SoundChain } from '../src/chain.js';
const RATE = 48000;
const analysis = c => ({ sampleRate: RATE, channels: c, noise: Array.from({ length: c }, () => new Float32Array(1025).fill(1e-4)), hum: { tones: [60, 120, 180, 240, 300, 360] }, fadeTime: 0.6 });
for (const channels of [1, 2, 6]) {
	const seconds = 30;
	const data = Float32Array.from({ length: RATE * channels }, () => (Math.random() - 0.5) * 0.2);
	const row = [];
	for (const [name, s] of [['stereo', {}], ['surround', { sound: 'wide', strength: 0.7 }], ['tone', { tone: [3, 3, 3, 3, 3, 3] }], ['noise', { noise: 0.7 }], ['echo', { echo: 0.6 }], ['all', { sound: 'wide', strength: 0.7, tone: [3, 3, 3, 3, 3, 3], noise: 0.7, echo: 0.6 }]]) {
		const chain = new SoundChain({ sampleRate: RATE, channels, settings: { sound: 'stereo', left: 1, right: 1, ...s }, analysis: analysis(channels) });
		const t = performance.now();
		for (let i = 0; i < seconds; i++) for (let at = 0; at < RATE; at += 1536) chain.process(data.slice(at * channels, Math.min(RATE, at + 1536) * channels));
		row.push(`${name} ${(seconds * 1000 / (performance.now() - t)).toFixed(0)}x`);
	}
	console.log(`${channels} channels: ${row.join(', ')}`);
}
