// The sound report: everything needed to tell what a noise is, as text for a chat. It holds measurements and
// settings only, never the file's name.
import { OCTAVES, cellHz } from './analysis.js';
import { clock, diagnose, fixText } from './diagnose.js';
import { BANDS } from './filters.js';
import { VERSION } from './version.js';

const n0 = v => (v <= -119 ? 'none' : String(Math.round(v)));
const cell = (text, width) => String(text).padStart(width);
const SOUND = { stereo: 'Stereo', wide: 'Surround effect', same: 'Same sound in both speakers', keep: 'Keep original' };

/** Loudest level in each octave of one stretch, from its graph column. */
const columnOctaves = column => OCTAVES.map(([from, to]) => {
	let max = -150;
	column.forEach((v, i) => { const hz = cellHz(i); if (hz >= from && hz < to && v > max) max = v; });
	return max;
});

export const soundReport = ({ analysis: a, source, duration, spot, settings: s }) => {
	const lines = [];
	const add = (...x) => lines.push(...x);
	add(`SOUND REPORT (converter version ${VERSION}). All levels are dB below full scale, so -20 is louder than -60.`);
	add(`Source: ${source}, ${a.sampleRate / 1000} kHz, ${clock(duration)} long`);
	add(`Loudness: loud parts ${n0(a.loud)}, typical ${n0(a.typical)}, quietest ${n0(a.quietest)}, highest peak ${a.peak.toFixed(1)}`);
	add(`Steady noise in total: ${n0(a.noiseLevel)} (${Math.round(a.loud - a.noiseLevel)} dB below the loud parts)${a.channels > 1 ? `, per channel ${a.noisePerChannel.map(n0).join(' ')}` : ''}`);
	const column = a.columns[Math.min(a.columns.length - 1, Math.max(0, Math.floor(spot / duration * a.columns.length)))];
	const here = columnOctaves(column);
	add('', `Hz range | steady noise | loud moments | peak at ${clock(spot)}`);
	OCTAVES.forEach(([from, to], i) => {
		if (from < a.sampleRate / 2) add(`${cell(`${from}-${to}`, 11)} | ${cell(n0(a.octaves.quiet[i]), 5)} | ${cell(n0(a.octaves.loud[i]), 5)} | ${cell(n0(here[i]), 5)}`);
	});
	add('');
	add(a.hum ? `Mains hum: ${a.hum.hz.toFixed(2)} Hz, strongest part ${n0(a.hum.level)}` : 'Mains hum: none found');
	const tones = a.tones.slice(0, 8);
	add(tones.length ? 'Narrow tones (Hz, level, height over surroundings, share of the video):' : 'Narrow tones: none');
	for (const t of tones) add(`  ${t.hz.toFixed(t.hz < 1000 ? 1 : 0)} Hz, ${n0(t.level)}, +${Math.round(t.height)}, ${Math.round(t.share * 100)}%${t.fromHum ? ' (part of the hum)' : ''}`);
	add(`Fade after sounds: ${a.fadeTime ? `${a.fadeTime.toFixed(2)} s, from ${a.fades} stops` : 'too few stops to tell'}`);
	add(`Quietest moment in each tenth of the video: ${a.tenths.map(t => n0(t.level)).join(' ')}`);
	const loudest = [...a.tenths].sort((x, y) => y.level - x.level).slice(0, 3);
	if (loudest.length > 1) add(`Loudest background at: ${loudest.map(t => `${clock(t.time)} (${n0(t.level)})`).join(', ')}`);
	add(`Overload: ${a.clips.length ? `${a.clips.length} places, first at ${clock(a.clips[0])}` : 'none'}`);
	if (a.sides) add(`Left against right: ${a.sides.difference >= 0 ? '+' : ''}${a.sides.difference.toFixed(1)} dB, likeness ${a.sides.likeness.toFixed(2)} (1 = same sound, 0 = unrelated)`);
	add(`Highest sound: about ${Math.round(a.highest / 100) / 10} kHz`);
	add('', 'The page found:');
	for (const d of diagnose(a)) add(`- ${d.title} (${d.sure})${d.fix ? ` -> ${fixText(d.fix)}` : ''}`);
	add('', `Settings now: ${SOUND[s.sound]}${s.sound === 'wide' ? ` ${Math.round(s.strength * 100)}%` : ''}, left ${Math.round(s.left * 100)}%, right ${Math.round(s.right * 100)}%`);
	add(`Remove noise ${s.noise ? `${Math.round(s.noise * 100)}%` : 'off'}, Reduce echo ${s.echo ? `${Math.round(s.echo * 100)}%` : 'off'}, cuts ${s.cuts.length ? s.cuts.map(c => `${c.from}-${c.to} Hz`).join(', ') : 'none'}`);
	add(`Tone: ${s.tone.some(Boolean) ? BANDS.map((b, i) => `${b.name} ${s.tone[i] > 0 ? '+' : ''}${s.tone[i]}`).join(', ') : 'all at 0'}`);
	return lines.join('\n');
};
