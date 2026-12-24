import { AudioSampleSink, BlobSource } from 'mediabunny';
import {
	ConversionCanceledError, analyze, audioName, channelName, createConversion, createStereoMixer, plan, verify, videoName,
} from './convert.js';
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
	audioIndex: $('track').value === 'all' || !$('track').value ? 'all' : Number($('track').value),
});

let planRun = 0;
const refresh = async () => {
	if (!info) return;
	const s = settings();
	$('left-out').textContent = `${$('left').value}%`;
	$('right-out').textContent = `${$('right').value}%`;
	$('strength-out').textContent = `${$('strength').value}%`;
	show('effect', s.sound === 'wide');
	show('compare', s.sound === 'wide');
	show('loud', s.left > 1 || s.right > 1);
	show('balance', s.sound !== 'keep');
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

// ---------- Listening to the balance ----------

let player = null;
const listenTrack = () => {
	const { audioIndex } = settings();
	return info?.audio[audioIndex === 'all' ? 0 : audioIndex];
};
const stopListening = () => {
	player?.stop();
	player = null;
	$('listen').textContent = 'Listen to a sample';
};
const listen = () => {
	if (player) { stopListening(); return; }
	say('listen-error', '');
	const context = new AudioContext(); // Made inside the tap, or phones stay silent
	const splitter = context.createChannelSplitter(2);
	const merger = context.createChannelMerger(2);
	const gains = [context.createGain(), context.createGain()];
	gains.forEach((g, i) => { splitter.connect(g, i); g.connect(merger, 0, i); });
	merger.connect(context.destination);
	const from = info.duration * 0.2;
	const length = 30;
	let run = 0;
	let nodes = [];
	let startAt = null; // Clock time of position 0 of the video

	const mine = {
		stop: () => { run++; void context.close(); },
		update: () => {
			const s = settings();
			gains[0].gain.value = s.left;
			gains[1].gain.value = s.right;
		},
		/** Starts, or carries on from the same place with the new settings. */
		play: async () => {
			const me = ++run;
			const s = settings();
			const mix = createStereoMixer({ ...s, left: 1, right: 1 });
			const resume = startAt === null ? from : Math.max(from, context.currentTime + 0.25 - startAt);
			const old = nodes;
			nodes = [];
			let switched = false;
			let end = 0;
			try {
				const sink = new AudioSampleSink(listenTrack().track);
				// Half a second early, so the effect is already running where the sound carries on
				for await (const sample of sink.samples(Math.max(0, resume - 0.5), from + length)) {
					if (me !== run) { sample.close(); return; }
					const mixed = mix(sample);
					const { numberOfFrames, sampleRate, timestamp, duration } = sample;
					sample.close();
					if (timestamp < resume) continue;
					const buffer = context.createBuffer(2, numberOfFrames, sampleRate);
					for (const c of [0, 1]) {
						const channel = buffer.getChannelData(c);
						for (let i = 0; i < channel.length; i++) channel[i] = mixed[i * 2 + c];
					}
					startAt ??= context.currentTime + 0.15 - timestamp;
					const at = startAt + timestamp;
					if (!switched) {
						switched = true;
						for (const n of old) n.stop(Math.max(context.currentTime, at));
					}
					end = at + duration;
					if (at < context.currentTime) continue; // Decoded too late to play in time
					const node = context.createBufferSource();
					node.buffer = buffer;
					node.connect(splitter);
					node.start(at);
					nodes.push(node);
				}
				if (!switched) {
					if (startAt === null) throw new Error('No sound at that point');
					for (const n of old) n.stop();
				}
				setTimeout(() => { if (player === mine && me === run) stopListening(); }, Math.max(0, end - context.currentTime) * 1000 + 200);
			} catch (e) {
				if (me !== run) return;
				console.error(e);
				stopListening();
				say('listen-error', "The sample couldn't be played. You can still convert.");
			}
		},
	};
	player = mine;
	$('listen').textContent = 'Stop';
	mine.update();
	void mine.play();
};

// ---------- Choosing a file ----------

const reset = () => {
	stopListening();
	info?.input.dispose();
	info = null;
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
	const conversion = await createConversion(info, s, destination.target, destination);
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
$('setup').addEventListener('input', () => { player?.update?.(); void refresh(); });
$('setup').addEventListener('change', (e) => {
	if (!player || !(e.target.name === 'sound' || e.target.id === 'strength' || e.target.id === 'track')) return;
	if (settings().sound === 'keep') stopListening();
	else void player.play();
});
$('setup').addEventListener('submit', (e) => { e.preventDefault(); void start(); });
$('reset').addEventListener('click', () => { $('left').value = 100; $('right').value = 100; player?.update?.(); void refresh(); });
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
