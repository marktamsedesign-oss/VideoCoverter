import { BlobSource } from 'mediabunny';
import {
	ConversionCanceledError, analyze, audioName, channelName, checkSound, createConversion, plan, verify, videoName,
} from './convert.js';
import { hasEdits } from './chain.js';
import { BANDS } from './filters.js';
import { cellHz } from './analysis.js';
import { cutAround, diagnose, fixText, hzText } from './diagnose.js';
import { cellAt, drawMap, drawSpectrum, liveCells, readCell, timeAt } from './graph.js';
import { SAMPLE_LENGTH, SamplePlayer } from './player.js';
import { soundReport } from './report.js';
import { listMkvTracks } from './mkv-tracks.js';
import { cleanUp, openDestination } from './save.js';

const $ = id => document.getElementById(id);
const show = (id, on = true) => { $(id).hidden = !on; };
const say = (id, text) => { $(id).textContent = text; show(id, !!text); };

let file = null;
let info = null;
let subtitles = [];
let running = null; // { conversion, destination, cancelled }
let result = null; // { file, url, destination }

// ---------- Wording ----------

const OLD_PICTURES = [
	[/^V_MPEG4\/(ISO|MS)/, 'Xvid/DivX'], [/^V_MPEG[12]/, 'MPEG-2'], [/^V_MS\/VFW/, 'an old AVI-style format'],
	[/^V_THEORA/, 'Theora'], [/^V_REAL/, 'RealVideo'],
];
const pictureName = (video) => {
	if (video.codec) return videoName(video.codec) + (video.tenBit && video.codec === 'avc' ? ' 10-bit' : '') + (video.hdr ? ' HDR' : '');
	return OLD_PICTURES.find(([re]) => re.test(String(video.internalId)))?.[1] ?? 'an unknown format';
};
const soundName = a => `${a.codec ? audioName(a.codec) : 'an unknown sound format'}, ${channelName(a.channels)}`;
const languages = 'DisplayNames' in Intl ? new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }) : null;
const languageName = (code) => {
	if (!code || code === 'und') return '';
	try { return languages?.of(code) ?? ''; } catch { return ''; }
};
const sizeText = bytes => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const timeText = (seconds) => {
	const s = Math.round(seconds);
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
};
const notices = (id, list) => $(id).replaceChildren(...list.map(text => Object.assign(document.createElement('li'), { textContent: text })));

// ---------- Settings ----------

const settings = () => ({
	picture: info?.video?.tvSafe ? 'keep' : document.querySelector('[name=picture]:checked').value,
	sound: document.querySelector('[name=sound]:checked').value,
	strength: $('strength').value / 100,
	left: $('left').value / 100,
	right: $('right').value / 100,
	noise: $('noise').checked ? $('noise-amount').value / 100 : 0,
	echo: $('echo').checked ? $('echo-amount').value / 100 : 0,
	tone: BANDS.map((_, i) => Number($(`tone-${i}`).value)),
	cuts: cuts.slice(),
	audioIndex: $('track').value === 'all' || !$('track').value ? 'all' : Number($('track').value),
});

let cuts = []; // Frequency ranges to take out, as { from, to } in Hz

let planRun = 0;
const refresh = async () => {
	if (!info) return;
	const s = settings();
	$('left-out').textContent = `${$('left').value}%`;
	$('right-out').textContent = `${$('right').value}%`;
	$('strength-out').textContent = `${$('strength').value}%`;
	show('effect', s.sound === 'wide');
	show('loud', s.left > 1 || s.right > 1);
	for (const id of ['balance', 'editor', 'listening']) show(id, s.sound !== 'keep');
	for (const id of ['noise', 'echo']) {
		show(`${id}-row`, $(id).checked);
		$(`${id}-amount-out`).textContent = `${$(`${id}-amount`).value}%`;
	}
	show('slower', !!(s.noise || s.echo));
	s.tone.forEach((dB, i) => { $(`tone-${i}-out`).textContent = dB ? `${dB > 0 ? '+' : '−'}${Math.abs(dB)} dB` : '0'; });
	const count = !!s.noise + !!s.echo + s.cuts.length + s.tone.filter(Boolean).length;
	$('edits').textContent = count ? `${count} ${count === 1 ? 'change' : 'changes'} on` : 'Find and remove noise';
	const run = ++planRun;
	const p = await plan(info, s);
	if (run !== planRun) return;

	const notes = [];
	let cannot = '';
	const { video } = info;
	if (!video) {
		cannot = 'This file has no picture in it, so there is no video to convert.';
	} else if (p.picture.action === 'impossible') {
		if (!video.codec) {
			cannot = `The picture is in ${pictureName(video)}, and this page can't convert that.`;
		} else if (p.picture.reason === 'encode') {
			cannot = "This browser can't make H.264 video. Try the latest Chrome, Edge or Safari, or choose Keep as is.";
		} else if (p.picture.reason === 'decode') {
			cannot = `This browser can't open ${pictureName(video)} pictures. Try another browser or device, or choose Keep as is.`;
		} else {
			cannot = `${pictureName(video)} can't go into an MP4 as it is. Choose TV safe instead.`;
		}
	} else if (s.picture === 'keep' && !video.tvSafe) {
		notes.push(video.codec === 'hevc'
			? 'The picture is H.265. Newer TVs usually play it, but many older ones do not. If yours shows no picture, use TV safe.'
			: `The picture is ${pictureName(video)}${video.codec === 'avc' && !video.tenBit ? ' at a high resolution or level' : ''}, which many TVs can't play. TV safe is the surer choice.`);
	} else if (s.picture === 'tv' && video.hdr) {
		notes.push('This is an HDR video. In TV safe, the colors may look paler.');
	}

	const dropped = info.audio.filter((_, i) => p.sound[i].action === 'drop');
	const kept = p.sound.filter(x => x.action === 'copy' || x.action === 'convert').length;
	if (!info.audio.length) {
		notes.push('This video has no sound, so the MP4 will be silent too.');
	} else if (dropped.length) {
		const names = [...new Set(dropped.map(soundName))].join(' and ');
		notes.push(kept
			? `One or more sound tracks (${names}) can't be converted here and will be left out.`
			: `The sound (${names}) can't be converted here. The MP4 will have no sound.`);
	}
	if (info.extraVideos) notes.push('The file has more than one picture track. Only the first is used.');
	if (subtitles.length) {
		notes.push(`${subtitles.length === 1 ? 'The subtitle track' : `The ${subtitles.length} subtitle tracks`} won't be copied to the MP4.`);
	}
	if (file.size > 4.2e9 && s.picture === 'keep') {
		notes.push("This file is over 4 GB. A USB stick formatted as FAT32 can't hold it, so use exFAT if your TV reads it.");
	}
	notices('notices', notes);
	say('cannot', cannot);
	$('convert').disabled = !!cannot;
	show('sound-card', info.audio.length > 0);
	$('listen').disabled = !listenTrack()?.canDecode;
};

// ---------- Listening ----------

let player = null;
let sampleFrom = 0;
const listenIndex = () => { const { audioIndex } = settings(); return audioIndex === 'all' ? 0 : audioIndex; };
const listenTrack = () => info?.audio[listenIndex()];
const stopListening = () => {
	player?.stop();
	player = null;
	$('listen').textContent = 'Listen to a sample';
	redraw();
};
const listen = () => {
	if (player) { stopListening(); return; }
	say('listen-error', '');
	player = new SamplePlayer({
		track: listenTrack().track,
		from: sampleFrom,
		getSettings: settings,
		getAnalysis: () => listenTrack()?.analysis,
		onEnd: (error) => {
			if (error) {
				console.error(error);
				say('listen-error', "The sample couldn't be played. You can still convert.");
			}
			stopListening();
		},
	});
	$('listen').textContent = 'Stop';
	requestAnimationFrame(redraw);
};
let changing = 0;
/** Lets the sample carry on with the new settings, a moment after the last change. */
const soundChanged = () => {
	clearTimeout(changing);
	if (settings().sound === 'keep') { if (player) stopListening(); return; }
	changing = setTimeout(() => void player?.play(), 120);
};

// ---------- Editing the sound ----------

$('tone').replaceChildren(...BANDS.map((band, i) => {
	const row = document.createElement('label');
	row.className = 'slider tone';
	const name = document.createElement('span');
	name.append(band.name, Object.assign(document.createElement('small'), { textContent: hzText(band.hz) }));
	const input = Object.assign(document.createElement('input'), { type: 'range', id: `tone-${i}`, min: -12, max: 12, step: 1, value: 0 });
	input.setAttribute('aria-label', `${band.name}, around ${hzText(band.hz)}, in dB`);
	row.append(name, input, Object.assign(document.createElement('output'), { id: `tone-${i}-out`, textContent: '0' }));
	return row;
}));

let touched = null; // Place on the graph that is being read
let live = null;
let levels = null;
const redraw = () => {
	const analysis = listenTrack()?.analysis;
	if (!analysis || !$('editor').open) return;
	live = null;
	if (player) {
		levels ??= new Float32Array(player.analyser.frequencyBinCount);
		live = liveCells(player.analyser, levels);
	}
	drawSpectrum($('spectrum'), { average: analysis.average, live, marks: marksOf(analysis), cuts, pointer: touched });
	drawMap($('map'), { columns: analysis.columns, duration: info.duration, from: sampleFrom, length: SAMPLE_LENGTH, now: player ? player.time : null });
	if (touched !== null) {
		const text = v => (v < -100 ? 'below −100 dB' : `${v.toFixed(0).replace('-', '−')} dB`);
		$('reading').textContent = `${readCell(touched)}: whole video ${text(analysis.average[touched])}${live ? `, playing now ${text(live[touched])}` : ''}`;
	}
	if (player) requestAnimationFrame(redraw);
};

const marksOf = a => [
	...a.hum ? [{ hz: a.hum.hz, text: 'hum' }] : [],
	...diagnose(a).filter(d => d.id === 'tone').map(d => ({ hz: (d.fix.from + d.fix.to) / 2, text: d.title.split(' ')[0].toLowerCase() })),
];

// ---------- Cutting frequencies ----------

const showCuts = () => {
	$('cuts').replaceChildren(...cuts.map((c) => {
		const li = document.createElement('li');
		const button = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: 'Remove' });
		button.setAttribute('aria-label', `Remove the cut from ${c.from} to ${c.to} Hz`);
		button.addEventListener('click', () => { cuts = cuts.filter(x => x !== c); changed(); });
		li.append(`${c.from} to ${c.to} Hz`, button);
		return li;
	}));
};
/** After a button changed a setting. */
const changed = () => {
	showCuts();
	const a = listenTrack()?.analysis;
	if (a) findings(a);
	void refresh();
	soundChanged();
	if (!player) redraw();
};
const addCut = (from, to) => {
	say('cut-error', '');
	if (!(from >= 20 && to <= 20000 && to > from)) {
		say('cut-error', 'Enter two numbers between 20 and 20000, the lower one first.');
		return;
	}
	if (cuts.length >= 8) {
		say('cut-error', 'That is the most cuts at once. Remove one first.');
		return;
	}
	if (!cuts.some(c => c.from === from && c.to === to)) cuts.push({ from, to });
	changed();
};

// ---------- What was found, and what helps ----------

const isDone = (fix) => {
	const s = settings();
	switch (fix.type) {
		case 'noise': return s.noise > 0;
		case 'echo': return s.echo > 0;
		case 'cut': return cuts.some(c => c.from <= fix.from && c.to >= fix.to);
		case 'same': return s.sound === 'same';
		case 'balance': return s.left === fix.left / 100 && s.right === fix.right / 100;
		default: return true;
	}
};
const apply = (fix) => {
	if (fix.type === 'noise' || fix.type === 'echo') {
		$(fix.type).checked = true;
		$(`${fix.type}-amount`).value = fix.amount;
	} else if (fix.type === 'cut') {
		addCut(fix.from, fix.to);
		return;
	} else if (fix.type === 'same') {
		document.querySelector('[name=sound][value=same]').checked = true;
	} else {
		$('left').value = fix.left;
		$('right').value = fix.right;
	}
	changed();
};
const findings = (a) => {
	$('findings').replaceChildren(...diagnose(a).map(({ found, title, text, fix }) => {
		const li = document.createElement('li');
		li.className = found ? 'found' : '';
		li.append(Object.assign(document.createElement('b'), { textContent: title }), text);
		if (fix) {
			const done = isDone(fix);
			const button = Object.assign(document.createElement('button'), {
				type: 'button', className: 'secondary', disabled: done, textContent: `${done ? 'Done: ' : ''}${fixText(fix)}`,
			});
			button.addEventListener('click', () => apply(fix));
			li.append(document.createElement('br'), button);
		}
		return li;
	}));
};

const writeReport = () => {
	const index = listenIndex();
	const a = info.audio[index];
	$('report').value = soundReport({
		analysis: a.analysis,
		source: `${soundName(a)}${info.audio.length > 1 ? `, track ${index + 1} of ${info.audio.length}` : ''}`,
		duration: info.duration,
		spot: player ? player.time : sampleFrom,
		settings: settings(),
	});
	return $('report').value;
};
const copyReport = async () => {
	const text = writeReport();
	const tell = (good, words) => { $('copied').textContent = words; $('copied').className = good ? 'good' : 'quiet'; };
	try {
		await navigator.clipboard.writeText(text);
		tell(true, 'Copied. Now paste it in your chat with Claude.');
		return;
	} catch { /* Blocked, so try the older way */ }
	$('report-details').open = true;
	$('report').focus();
	$('report').setSelectionRange(0, text.length);
	let done = false;
	try { done = document.execCommand('copy'); } catch { /* No */ }
	tell(done, done ? 'Copied. Now paste it in your chat with Claude.' : "This browser didn't allow copying. Hold a finger on the text below, choose Select All, then Copy.");
};

let checkRun = 0;
const check = async () => {
	if (!info || !$('editor').open || !listenTrack()?.canDecode) return;
	const run = ++checkRun;
	const mine = info;
	const index = listenIndex();
	const ready = !!info.audio[index].analysis;
	say('check-error', '');
	show('checking', !ready);
	show('tools', ready);
	$('checking-bar').value = 0;
	try {
		const a = await checkSound(info, index, {
			onProgress: (p) => { if (run === checkRun) $('checking-bar').value = p * 100; },
			isCancelled: () => info !== mine || run !== checkRun,
		});
		if (run !== checkRun || info !== mine) return;
		if (!a) throw new Error('No sound to check');
		findings(a);
		show('checking', false);
		show('tools');
		redraw();
	} catch (e) {
		if (run !== checkRun || info !== mine) return;
		console.error(e);
		show('checking', false);
		say('check-error', "The sound couldn't be checked, so it can't be edited here. You can still convert.");
	}
};
const undoEdits = () => {
	for (const id of ['noise', 'echo']) $(id).checked = false;
	cuts = [];
	showCuts();
	BANDS.forEach((_, i) => { $(`tone-${i}`).value = 0; });
};

// ---------- Choosing a file ----------

const reset = () => {
	stopListening();
	checkRun++;
	info?.input.dispose();
	info = null;
	touched = null;
	$('reading').textContent = 'Touch the graph to read a frequency and its level in dB.';
	$('editor').open = false;
	$('report').value = '';
	$('copied').textContent = '';
	show('cut-here', false);
	say('cut-error', '');
	undoEdits();
	file = null;
	if (result) {
		URL.revokeObjectURL(result.url);
		$('preview').removeAttribute('src');
		$('preview').load();
		if (result.destination.kind !== 'picked') void result.destination.discard();
		result = null;
	}
	for (const id of ['setup', 'working', 'done', 'failed']) show(id, false);
	show('pick');
	$('file').value = '';
};

const open = async (chosen) => {
	if (!chosen || running) return;
	reset();
	say('pick-error', '');
	$('drop-title').textContent = 'Opening the video…';
	try {
		file = chosen;
		info = await analyze(new BlobSource(chosen));
		subtitles = (await listMkvTracks(chosen)).filter(t => t.type === 17);
	} catch (e) {
		console.error(e);
		file = null;
		info = null;
		say('pick-error', e.code === 'unreadable'
			? `"${chosen.name}" couldn't be opened. It may be damaged, copy-protected or not a video.`
			: "The video couldn't be opened. Check your connection, reload the page and try again.");
		return;
	} finally {
		$('drop-title').textContent = 'Choose a video';
	}

	$('file-name').textContent = chosen.name;
	const { video, audio } = info;
	$('file-facts').textContent = [
		sizeText(chosen.size), info.duration ? timeText(info.duration) : '',
		video ? `${pictureName(video)} ${video.width}×${video.height}` : '',
		audio.length === 1 ? soundName(audio[0]) : audio.length ? `${audio.length} sound tracks` : 'no sound',
	].filter(Boolean).join(' · ');

	const options = audio.map((a, i) => new Option(
		`${i + 1}. ${[languageName(a.language), a.name, soundName(a)].filter(Boolean).join(', ')}`, String(i)));
	$('track').replaceChildren(new Option(`Keep all ${audio.length}`, 'all'), ...options);
	show('track-row', audio.length > 1);

	show('picture-ok', !!video?.tvSafe);
	show('picture-options', !video?.tvSafe);
	show('picture-card', !!video);
	// H.265 plays on most newer TVs, so the quick way comes first there. The rest rarely plays from MP4.
	const quickFirst = !video || video.codec === 'hevc' || !video.canDecode || (video.codec === 'avc' && !video.tenBit);
	document.querySelector(`[name=picture][value=${quickFirst ? 'keep' : 'tv'}]`).checked = true;
	sampleFrom = info.duration * 0.2;
	await refresh();
	show('pick', false);
	show('setup');
};

// ---------- Converting ----------

const outputName = name => name.replace(/\.[^.]+$/, '') + (/\.mp4$/i.test(name) ? ' (TV)' : '') + '.mp4';

const failureText = (e) => {
	if (e.code === 'space' || e.name === 'QuotaExceededError') {
		return "There isn't enough free space for the MP4. Free some space, or use a computer for this one.";
	}
	if (e.code === 'memory') {
		return "This browser can't store a file this big, which often happens in a private window. Try a normal window, or Chrome or Edge on a computer.";
	}
	if (e.name === 'NotReadableError' || e.name === 'NotFoundError') {
		return "The original video can't be read any more. If it was moved or its drive was unplugged, choose it again.";
	}
	return 'This video could not be converted here. Try the other Picture choice, or another browser such as Chrome or Safari.';
};

const execute = async (s, destination) => {
	const conversion = await createConversion(info, s, destination.target, {
		...destination,
		onCheck: (p) => {
			$('percent').textContent = 'Checking the sound first…';
			$('bar').value = p * 100;
		},
		isCancelled: () => running?.cancelled,
	});
	if (running.cancelled) throw new ConversionCanceledError();
	running.conversion = conversion;
	const started = performance.now();
	conversion.onProgress = (progress) => {
		const percent = Math.min(99, Math.floor(progress * 100));
		$('bar').value = percent;
		$('percent').textContent = `${percent}%`;
		document.title = `${percent}% - MKV to MP4 for TV`;
		const elapsed = (performance.now() - started) / 1000;
		if (elapsed > 5 && progress > 0.01) {
			$('remaining').textContent = `about ${timeText((elapsed / progress) * (1 - progress))} left`;
		}
	};
	await conversion.execute();
	$('percent').textContent = 'Checking the MP4…';
	$('remaining').textContent = '';
	return destination.finish();
};

const start = async () => {
	if (running || !info) return;
	stopListening();
	say('cannot', '');
	const s = settings();
	let destination;
	try {
		destination = await openDestination(outputName(file.name), file.size);
	} catch (e) {
		if (e.name === 'AbortError') { // Closed the save window
			say('cannot', 'To start, press Convert again and choose where to save the MP4.');
			return;
		}
		console.error(e);
		fail(e);
		return;
	}
	running = { conversion: null, destination, cancelled: false };
	const p = await plan(info, s);
	const reencodes = p.picture.action === 'convert';
	$('working-title').textContent = reencodes ? 'Converting picture and sound' : 'Making the MP4';
	$('bar').value = 0;
	$('percent').textContent = '0%';
	$('remaining').textContent = '';
	show('setup', false);
	show('working');
	scrollTo(0, 0);

	let lock = null;
	const keepAwake = async () => {
		try {
			if (document.visibilityState === 'visible') lock = await navigator.wakeLock?.request('screen');
		} catch { /* Optional */ }
	};
	await keepAwake();
	document.addEventListener('visibilitychange', keepAwake);

	try {
		const mp4 = await execute(s, destination);
		const counts = {
			video: true,
			audio: p.sound.filter(x => x.action === 'copy' || x.action === 'convert').length,
		};
		const check = await verify(new BlobSource(mp4), info, counts).catch(() => ({ ok: false }));
		finished(mp4, destination, p, check, s);
	} catch (e) {
		const cancelled = running.cancelled || e instanceof ConversionCanceledError;
		await destination.discard();
		if (cancelled) {
			show('working', false);
			show('setup');
		} else {
			console.error(e);
			fail(e);
		}
	} finally {
		running = null;
		document.removeEventListener('visibilitychange', keepAwake);
		void lock?.release().catch(() => {});
		document.title = 'MKV to MP4 for TV';
	}
};

const fail = (e) => {
	for (const id of ['setup', 'working']) show(id, false);
	$('failed-text').textContent = failureText(e);
	show('failed');
};

const finished = (mp4, destination, p, check, s) => {
	result = { file: mp4, destination, url: URL.createObjectURL(mp4) };
	show('working', false);
	show('done');
	const picked = destination.kind === 'picked';
	$('done-title').textContent = !check.ok ? 'The MP4 may be incomplete' : picked ? 'Your MP4 is saved' : 'Your MP4 is ready';
	const sound = check.audio?.[0];
	$('done-facts').textContent = [
		mp4.name, sizeText(mp4.size),
		p.picture.action === 'copy' ? 'picture copied, no quality loss' : 'picture converted to H.264',
		sound ? `${channelName(sound.channels)} sound${s.sound === 'wide' ? ` with surround effect at ${Math.round(s.strength * 100)}%` : ''}` : 'no sound',
		s.sound !== 'keep' && sound && (s.left !== 1 || s.right !== 1)
			? `left ${Math.round(s.left * 100)}%, right ${Math.round(s.right * 100)}%` : '',
		s.sound !== 'keep' && sound && hasEdits(s)
			? [s.noise && 'noise removed', s.echo && 'echo reduced', s.cuts.length && 'frequency cut', s.tone.some(Boolean) && 'tone changed'].filter(Boolean).join(', ') : '',
	].filter(Boolean).join(' · ');
	const notes = [];
	if (!check.ok) {
		notes.push(check.length
			? `The MP4 is ${timeText(check.length)} long, and the original is ${timeText(info.duration)}. The original may be damaged near the end. Watch the ending before you delete it.`
			: "The finished file couldn't be read back. Keep the original and try again.");
	}
	notices('done-notices', notes);
	show('save', !picked);
	$('save').href = result.url;
	$('save').download = mp4.name;
	let canShare = false;
	try { canShare = !picked && navigator.maxTouchPoints > 0 && !!navigator.canShare?.({ files: [mp4] }); } catch { /* No */ }
	show('share', canShare);
	show('preview');
	show('preview-note', false);
	$('preview').src = result.url;
};

// ---------- Buttons ----------

$('file').addEventListener('change', e => open(e.target.files[0]));
for (const type of ['dragenter', 'dragover']) $('drop').addEventListener(type, () => $('drop').classList.add('over'));
for (const type of ['dragleave', 'drop']) $('drop').addEventListener(type, () => $('drop').classList.remove('over'));
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', (e) => { e.preventDefault(); void open(e.dataTransfer?.files[0]); });
$('change').addEventListener('click', reset);
$('again').addEventListener('click', reset);
$('back').addEventListener('click', () => { show('failed', false); show(info ? 'setup' : 'pick'); });
$('setup').addEventListener('input', () => {
	const a = listenTrack()?.analysis;
	if (a && $('editor').open) findings(a);
	void refresh();
	soundChanged();
});
$('track').addEventListener('change', () => { stopListening(); void check(); });
$('editor').addEventListener('toggle', () => { void check(); redraw(); });
$('undo').addEventListener('click', () => { undoEdits(); changed(); });
$('cut-add').addEventListener('click', () => addCut(Math.round($('cut-from').value), Math.round($('cut-to').value)));
for (const id of ['cut-from', 'cut-to']) {
	$(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('cut-add').click(); } });
	$(id).addEventListener('input', e => e.stopPropagation()); // Counts only once Cut is pressed
}
$('cut-here').addEventListener('click', () => { const c = cutAround(cellHz(touched)); addCut(Math.max(20, c.from), c.to); });
$('copy').addEventListener('click', () => void copyReport());
$('report-details').addEventListener('toggle', () => { if ($('report-details').open && listenTrack()?.analysis) writeReport(); });
const readGraph = (e) => { touched = cellAt($('spectrum'), e.clientX);
	const c = cutAround(cellHz(touched));
	$('cut-here').textContent = `Cut ${Math.max(20, c.from)} to ${c.to} Hz`;
	show('cut-here');
	if (!player) redraw();
};
$('spectrum').addEventListener('pointerdown', readGraph);
$('spectrum').addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse' || e.buttons) readGraph(e); });
$('map').addEventListener('click', (e) => {
	sampleFrom = Math.max(0, Math.min(timeAt($('map'), e.clientX, info.duration), info.duration - Math.min(5, info.duration / 2)));
	if (player) { stopListening(); listen(); }
	redraw();
});
addEventListener('resize', () => redraw());
$('setup').addEventListener('submit', (e) => { e.preventDefault(); void start(); });
$('reset').addEventListener('click', () => { $('left').value = 100; $('right').value = 100; changed(); });
$('listen').addEventListener('click', listen);
$('cancel').addEventListener('click', () => {
	if (!running) return;
	running.cancelled = true;
	$('percent').textContent = 'Stopping…';
	void running.conversion?.cancel();
});
$('share').addEventListener('click', () => navigator.share({ files: [result.file] }).catch((e) => {
	if (e.name !== 'AbortError') notices('done-notices', ["Sharing didn't work. Use Save the MP4 instead."]);
}));
$('preview').addEventListener('error', () => { if (result) { show('preview', false); show('preview-note'); } });
$('preview').addEventListener('loadedmetadata', () => { if (!$('preview').videoWidth) show('preview-note'); });
addEventListener('beforeunload', (e) => { if (running) e.preventDefault(); });

if (!('VideoEncoder' in window) && !('AudioDecoder' in window)) {
	say('pick-error', 'This browser is too old for sound conversion. Update it, or use the latest Chrome, Edge or Safari.');
}
void cleanUp();
