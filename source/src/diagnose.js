// Turns the numbers of the sound check into plain words, each with the setting that helps.
import { OCTAVES } from './analysis.js';

const power = dB => 10 ** (dB / 10);
const round = n => Math.round(Math.abs(n));
export const hzText = hz => (hz >= 1000 ? `${(hz / 1000).toFixed(hz < 10000 ? 2 : 1)} kHz` : `${Math.round(hz)} Hz`);
export const clock = (seconds) => {
	const s = Math.round(seconds);
	const h = Math.floor(s / 3600);
	return `${h ? `${h}:` : ''}${h ? String(Math.floor(s % 3600 / 60)).padStart(2, '0') : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A cut that takes a steady tone out and leaves its surroundings. */
export const cutAround = (hz) => {
	const half = hz < 300 ? 4 : Math.max(8, hz * 0.012);
	return { from: Math.round(hz - half), to: Math.round(hz + half) };
};

/** What kind of steady noise it is, from where its energy lies. */
export const noiseKind = ({ octaves }) => {
	const p = octaves.quiet.map(power);
	const all = p.reduce((a, b) => a + b, 0) || 1;
	const share = (from, to) => p.reduce((s, v, i) => (OCTAVES[i][0] >= from && OCTAVES[i][1] <= to ? s + v : s), 0) / all;
	if (share(0, 180) > 0.6) return 'rumble';
	if (share(1400, 20000) > 0.6) return 'hiss';
	return 'broad';
};
const NOISE = {
	rumble: ['Rumble', 'A low, steady rumble, like wind, traffic or a motor'],
	hiss: ['Hiss', 'A steady "sss", like an old tape or a cheap microphone'],
	broad: ['Steady background noise', 'A steady rushing sound, like a fan or an air conditioner'],
};

/**
 * List of { id, found, sure ('sure' | 'likely' | 'maybe'), title, text, fix }. fix is one of
 * { type: 'noise' | 'echo', amount }, { type: 'cut', from, to }, { type: 'same' }, { type: 'balance', left, right }.
 */
export const diagnose = (a) => {
	const list = [];
	const add = (id, found, sure, title, text, fix = null) => list.push({ id, found, sure, title, text, fix });

	if (a.hum) {
		add('hum', true, a.hum.clear >= 2 ? 'sure' : 'likely', `Hum at ${a.hum.hz.toFixed(1)} Hz`,
			'A low, steady "mmm" from mains power.', { type: 'noise', amount: 70 });
	}

	const steady = a.tones.filter(t => !t.fromHum && t.share >= (t.hz < 300 ? 0.9 : 0.7) && t.height >= 12);
	// Music and singing hold notes too, but rarely a single one through the whole video
	for (const t of steady.slice(0, 3)) {
		const sure = steady.length > 4 || t.hz < 300 ? 'maybe' : t.share > 0.9 ? 'sure' : 'likely';
		const name = t.hz >= 1500 ? 'Whine' : t.hz >= 300 ? 'Steady tone' : 'Low steady tone';
		add('tone', true, sure, `${name} at ${hzText(t.hz)}`,
			`${t.hz >= 1500 ? 'A thin, high whistle' : 'One note'} that stays the same in ${Math.round(t.share * 100)}% of the video.${sure === 'maybe' ? ' It could be music or a voice, so listen before and after.' : ''}`,
			{ type: 'cut', ...cutAround(t.hz) });
	}

	const below = a.loud - a.noiseLevel;
	const kind = noiseKind(a);
	if (below < 25) {
		add('noise', true, a.columns.length < 6 ? 'likely' : 'sure', NOISE[kind][0],
			`${NOISE[kind][1]}, about ${round(below)} dB below the loud parts.${kind === 'rumble' ? ' If some stays, also cut 20 to 80 Hz.' : ''}`,
			{ type: 'noise', amount: below < 15 ? 85 : 70 });
	} else if (below < 45) {
		add('noise', false, 'likely', `A little ${NOISE[kind][0].toLowerCase()}`, `About ${round(below)} dB below the loud parts. You may only hear it in quiet scenes.`);
	} else {
		add('noise', false, 'sure', 'Clean background', a.hum || steady.length ? 'Nothing else steady stands out.' : 'No steady noise stands out.');
	}

	if (a.tenths.length >= 5) {
		const levels = a.tenths.map(t => t.level);
		const top = a.tenths.reduce((x, y) => (y.level > x.level ? y : x));
		const low = Math.min(...levels);
		// One stretch without a pause in the talking looks the same, so look for a neighbor that agrees
		const together = levels.some((l, i) => l - low > 12 && levels[i + 1] - low > 12);
		if (together && top.level - low > 12 && top.level > a.loud - 30 && below >= 15) {
			add('changing', true, 'maybe', `Louder background around ${clock(top.time)}`,
				'The quiet moments are much louder there than elsewhere. It may be music, a crowd, or a noise that comes and goes. Listen at that spot.');
		}
	}

	if (a.fadeTime >= 0.5) {
		add('echo', true, a.fades >= 20 ? 'likely' : 'maybe', 'Room echo',
			`Sounds take about ${a.fadeTime.toFixed(1)} s to die away, like in a hall or an empty room. Music can look the same.`, { type: 'echo', amount: 60 });
	} else if (a.fadeTime !== null) {
		add('echo', false, 'likely', 'No strong echo', 'Sounds stop quickly.');
	}

	if (a.clips.length >= 5) {
		add('clipping', true, 'sure', 'Recorded too loud', `The sound hits its limit in ${a.clips.length} places, first at ${clock(a.clips[0])}. That crackle is in the recording and can't be repaired here.`);
	}
	if (a.sides) {
		const d = a.sides.difference;
		const louder = d > 0 ? 'left' : 'right';
		if (Math.abs(d) > 25) {
			add('oneside', true, 'sure', `Only the ${louder} side has sound`, 'The other speaker stays silent.', { type: 'same' });
		} else if (Math.abs(d) > 4) {
			const less = Math.max(10, Math.round(100 * 10 ** (-Math.abs(d) / 20) / 5) * 5);
			add('balance', true, 'sure', `The ${louder} side is ${round(d)} dB louder`, 'Voices may seem to come from one side.',
				{ type: 'balance', left: d > 0 ? less : 100, right: d > 0 ? 100 : less });
		}
	}
	if (a.highest < 9000) {
		add('treble', false, 'sure', `Little sound above ${hzText(a.highest)}`, "The recording doesn't hold more treble, so the Treble slider changes little.");
	}
	return list;
};

export const fixText = (fix) => {
	switch (fix?.type) {
		case 'noise': return 'Turn on Remove noise';
		case 'echo': return 'Turn on Reduce echo';
		case 'cut': return `Cut ${fix.from} to ${fix.to} Hz`;
		case 'same': return 'Play it in both speakers';
		case 'balance': return 'Even out left and right';
		default: return '';
	}
};
