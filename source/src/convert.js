// Conversion logic without any page code, so it also runs in the Node tests.
import {
	ALL_FORMATS, AudioSample, AudioSampleSink, Conversion, ConversionCanceledError, Input, Mp4OutputFormat, Output, Quality,
	canEncodeAudio, canEncodeVideo,
} from 'mediabunny';
import { analyzeSound } from './analysis.js';
import { SoundChain, hasEdits } from './chain.js';

export const VIDEO_NAMES = {
	avc: 'H.264', hevc: 'H.265', vp8: 'VP8', vp9: 'VP9', av1: 'AV1', prores: 'ProRes', mpeg4: 'MPEG-4', mpeg2: 'MPEG-2',
};
export const AUDIO_NAMES = {
	aac: 'AAC', ac3: 'Dolby Digital (AC-3)', eac3: 'Dolby Digital Plus', dts: 'DTS', truehd: 'Dolby TrueHD',
	mp3: 'MP3', opus: 'Opus', vorbis: 'Vorbis', flac: 'FLAC',
};

export const videoName = codec => VIDEO_NAMES[codec] ?? 'an unknown format';
export const audioName = codec => AUDIO_NAMES[codec] ?? (codec?.startsWith('pcm') ? 'PCM' : 'an unknown format');
export const channelName = n => ({ 1: 'mono', 2: 'stereo', 6: '5.1 surround', 8: '7.1 surround' }[n] ?? `${n} channels`);

/** H.264 that ordinary TVs play: 8-bit, up to 1080p, level 4.2 or lower. */
export const isTvSafeVideo = ({ codec, codecString, width, height }) => {
	if (codec !== 'avc') return false;
	const match = /^avc[13]\.([0-9a-f]{2})[0-9a-f]{2}([0-9a-f]{2})$/i.exec(codecString ?? '');
	if (!match) return false;
	return ['42', '4d', '58', '64'].includes(match[1].toLowerCase())
		&& parseInt(match[2], 16) <= 0x2a
		&& Math.max(width, height) <= 1920 && Math.min(width, height) <= 1088;
};

const isTenBit = codecString => /^(avc[13]\.6e|hvc1\.2|hev1\.2|hvc1\.4|hev1\.4|vp09\.0[23]|av01\..*\.1[02])/i
	.test(codecString ?? '');

let addOnsLoaded = {};
/** Loads the decoder/encoder for formats that browsers lack, only when a file needs it. */
export const loadAddOns = async (audioCodecs, needsAac) => {
	const once = (key, load) => addOnsLoaded[key] ??= load().catch((e) => { delete addOnsLoaded[key]; throw e; });
	const jobs = [];
	if (audioCodecs.some(c => c === 'ac3' || c === 'eac3')) {
		jobs.push(once('ac3', async () => (await import('@mediabunny/ac3')).registerAc3Decoder()));
	}
	if (audioCodecs.includes('dts')) {
		jobs.push(once('dts', async () => (await import('@mediabunny/dts')).registerDtsDecoder()));
	}
	if (needsAac && !addOnsLoaded.aac && !(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 }))) {
		jobs.push(once('aac', async () => (await import('@mediabunny/aac-encoder')).registerAacEncoder()));
	}
	await Promise.all(jobs);
};

/** Reads what's in the file. Throws an Error with code 'unreadable' when it isn't a video we know. */
export const analyze = async (source) => {
	const input = new Input({ source, formats: ALL_FORMATS });
	let videoTracks;
	let audioTracks;
	try {
		videoTracks = await input.getVideoTracks();
		audioTracks = await input.getAudioTracks();
	} catch (cause) {
		throw Object.assign(new Error('Unreadable file', { cause }), { code: 'unreadable' });
	}
	const audio = [];
	for (const track of audioTracks) {
		audio.push({
			track,
			codec: await track.getCodec(),
			channels: await track.getNumberOfChannels(),
			sampleRate: await track.getSampleRate(),
			language: await track.getLanguageCode(),
			name: await track.getName(),
		});
	}
	await loadAddOns(audio.map(a => a.codec), true);
	for (const a of audio) a.canDecode = !!a.codec && await a.track.canDecode();

	let video = null;
	const track = videoTracks[0];
	if (track) {
		const codec = await track.getCodec();
		video = {
			track,
			codec,
			codecString: codec ? await track.getCodecParameterString() : null,
			internalId: await track.getInternalCodecId(),
			width: await track.getDisplayWidth(),
			height: await track.getDisplayHeight(),
			hdr: codec ? await track.hasHighDynamicRange() : false,
		};
		video.tenBit = isTenBit(video.codecString);
		video.tvSafe = isTvSafeVideo(video);
		video.canDecode = !!codec && await track.canDecode();
		video.canCopy = !!codec && new Mp4OutputFormat().getSupportedVideoCodecs().includes(codec);
	}
	const lengths = [];
	for (const t of [track, audioTracks[0]]) {
		if (t) lengths.push((await t.getDurationFromMetadata()) ?? (await t.computeDuration()));
	}
	return { input, video, extraVideos: Math.max(videoTracks.length - 1, 0), audio, duration: Math.max(0, ...lengths) };
};

/** Size and bitrate for the TV safe picture. */
export const tvSafeSize = (width, height) => {
	const portrait = height > width;
	const scale = Math.min(1, (portrait ? 1080 : 1920) / width, (portrait ? 1920 : 1080) / height);
	const even = n => Math.max(2, Math.round(n / 2) * 2);
	return { width: even(width * scale), height: even(height * scale) };
};
const tvSafeBitrate = ({ width, height }, sourceBitrate) => {
	const ceiling = Math.min(8e6, Math.max(1.5e6, width * height * 4));
	const wanted = sourceBitrate ? Math.max(1.5e6, sourceBitrate * 2) : ceiling;
	return Math.round(Math.min(ceiling, wanted));
};

/**
 * What will happen to the picture and to each chosen sound track.
 * settings: { picture: 'keep'|'tv', sound: 'stereo'|'wide'|'same'|'keep', strength: 0-1 (for 'wide'), left, right,
 *   audioIndex: number|'all', noise: 0-1, echo: 0-1, tone: dB for each of BANDS }
 * noise, echo and tone don't apply to 'keep'.
 */
export const plan = async (info, settings) => {
	const { video } = info;
	let picture = null;
	if (video) {
		if (settings.picture === 'tv' && !video.tvSafe) {
			const size = tvSafeSize(video.width, video.height);
			const canEncode = await canEncodeVideo('avc', size);
			picture = {
				action: video.canDecode && canEncode ? 'convert' : 'impossible',
				reason: !video.canDecode ? 'decode' : !canEncode ? 'encode' : null,
				size,
			};
		} else {
			picture = { action: video.canCopy ? 'copy' : 'impossible', reason: video.canCopy ? null : 'copy' };
		}
	}
	const mp4Audio = new Mp4OutputFormat().getSupportedAudioCodecs();
	const sound = info.audio.map((a, index) => {
		if (settings.audioIndex !== 'all' && settings.audioIndex !== index) return { action: 'unselected' };
		if (settings.sound === 'keep') {
			return { action: a.codec && mp4Audio.includes(a.codec) && !a.codec.startsWith('pcm') ? 'copy' : a.canDecode ? 'convert' : 'drop' };
		}
		const unchanged = settings.sound === 'stereo' && settings.left === 1 && settings.right === 1
			&& a.codec === 'aac' && a.channels === 2 && !hasEdits(settings);
		return { action: unchanged ? 'copy' : a.canDecode ? 'convert' : 'drop' };
	});
	return { picture, sound };
};

/** Sound of a block as interleaved numbers. */
export const samplesOf = (sample) => {
	const data = new Float32Array(sample.allocationSize({ planeIndex: 0, format: 'f32' }) / 4);
	sample.copyTo(data, { planeIndex: 0, format: 'f32' });
	return data;
};

/**
 * All sound changes as a processing step, one per track. The chain hands sound out a little later than it
 * gets it, so the times are moved back by as much, and the end is pushed out with silence. `end` is the time
 * of the track's end in the new file.
 */
const soundProcess = (settings, analysis, end) => {
	let chain = null;
	let skip = 0;
	let done = false;
	return (sample) => {
		const { numberOfChannels: channels, sampleRate, timestamp, duration } = sample;
		if (done) return null;
		if (chain?.channels !== channels || chain.sampleRate !== sampleRate) {
			chain = new SoundChain({ channels, sampleRate, settings, analysis });
			skip = chain.latency;
		}
		const block = (data, time) => {
			const cut = Math.min(skip, data.length / 2);
			skip -= cut;
			return cut * 2 === data.length ? [] : [new AudioSample({
				data: cut ? data.slice(cut * 2) : data,
				format: 'f32',
				numberOfChannels: 2,
				sampleRate,
				timestamp: Math.max(0, time + (cut - chain.latency) / sampleRate),
			})];
		};
		const out = block(chain.process(samplesOf(sample)), timestamp);
		if (chain.latency && end - (timestamp + duration) < duration / 2) {
			done = true;
			out.push(...block(chain.process(new Float32Array(chain.latency * channels)), timestamp + duration));
		}
		return out;
	};
};

/** Reads decoded sound by time for the check. Short tracks are kept in memory whole. */
const soundReader = (track, duration) => {
	const sink = new AudioSampleSink(track);
	const collect = async (from, to) => {
		const pieces = [];
		let length = 0;
		let start = null;
		let format = null;
		for await (const sample of sink.samples(from, to)) {
			format ??= { channels: sample.numberOfChannels, sampleRate: sample.sampleRate };
			if (sample.numberOfChannels === format.channels && sample.sampleRate === format.sampleRate) {
				start ??= sample.timestamp;
				const data = samplesOf(sample);
				pieces.push(data);
				length += data.length;
			}
			sample.close();
		}
		if (!format) return null;
		const data = new Float32Array(length);
		let at = 0;
		for (const p of pieces) { data.set(p, at); at += p.length; }
		return { ...format, data, start };
	};
	const part = (sound, from, to) => {
		if (!sound) return null;
		const index = t => Math.max(0, Math.round((t - sound.start) * sound.sampleRate)) * sound.channels;
		const data = sound.data.subarray(index(from), index(to));
		return data.length ? { ...sound, data } : null;
	};
	let whole = null;
	return async (from, to) => {
		if (duration <= 60) return part(await (whole ??= collect(0, duration + 1)), from, to);
		// A decoder needs a moment to get going, so start a little early
		return part(await collect(Math.max(0, from - 0.08), to), from, to);
	};
};

/** The sound check of a track, made once. */
export const checkSound = async (info, index, options = {}) => {
	const a = info.audio[index];
	if (!a.analysis) {
		const result = await analyzeSound(soundReader(a.track, info.duration), info.duration, options);
		if (result) a.analysis = result; // Null when stopped; another check may have finished meanwhile
	}
	return a.analysis ?? null;
};

/** Draws 10-bit/HDR frames on a normal 8-bit canvas, which H.264 for TVs needs. */
const eightBitProcess = ({ width, height }) => {
	let context;
	return (sample) => {
		context ??= new OffscreenCanvas(width, height).getContext('2d', { alpha: false });
		sample.draw(context, 0, 0, width, height);
		return context.canvas;
	};
};

export const createConversion = async (info, settings, target, { fastStart, onCheck, isCancelled }) => {
	const { video } = info;
	const { picture, sound } = await plan(info, settings);
	const output = new Output({ format: new Mp4OutputFormat({ fastStart }), target });
	const indexOf = track => info.audio.findIndex(a => a.track === track);
	const sourceBitrate = video && picture?.action === 'convert'
		? (await video.track.computePacketStats(300)).averageBitrate : null;
	const changed = settings.sound === 'keep' ? [] : sound.flatMap((x, i) => (x.action === 'convert' ? [i] : []));
	const ends = [];
	if (changed.length) {
		const used = [video?.track, ...info.audio.filter((_, i) => ['copy', 'convert'].includes(sound[i].action)).map(a => a.track)].filter(Boolean);
		const start = Math.max(0, Math.min(...await Promise.all(used.map(t => t.getFirstTimestamp()))));
		for (const i of changed) {
			if (settings.noise || settings.echo) await checkSound(info, i, { onProgress: onCheck, isCancelled });
			if (isCancelled?.()) throw new ConversionCanceledError();
			ends[i] = await info.audio[i].track.computeDuration() - start;
		}
	}
	const conversion = await Conversion.init({
		input: info.input,
		output,
		showWarnings: false,
		video: (track) => {
			if (track !== video.track || picture.action === 'impossible') return { discard: true };
			// Room for the table at the start of the file, roomy because frame rates can vary
			const maximumPacketCount = Math.ceil(info.duration * 64) + 2000;
			if (picture.action === 'copy') return { maximumPacketCount };
			return {
				codec: 'avc',
				forceTranscode: true,
				...picture.size,
				fit: 'contain',
				quality: new Quality({ bitrate: tvSafeBitrate(picture.size, sourceBitrate) }),
				keyFrameInterval: 2,
				maximumPacketCount,
				...(video.tenBit || video.hdr) && globalThis.OffscreenCanvas
					? { process: eightBitProcess(picture.size), processedWidth: picture.size.width, processedHeight: picture.size.height }
					: {},
			};
		},
		audio: (track) => {
			const { action } = sound[indexOf(track)];
			if (action === 'unselected' || action === 'drop') return { discard: true };
			if (action === 'copy') return {};
			const { sampleRate } = info.audio[indexOf(track)];
			const options = { codec: 'aac', forceTranscode: true, quality: new Quality({ bitrate: 192000 }) };
			if (sampleRate > 48000) options.sampleRate = 48000;
			if (settings.sound !== 'keep') {
				options.process = soundProcess(settings, info.audio[indexOf(track)].analysis, ends[indexOf(track)]);
				options.processedNumberOfChannels = 2;
			} else {
				options.quality = new Quality({ bitrate: 96000 * Math.max(2, info.audio[indexOf(track)].channels) });
			}
			return options;
		},
	});
	return conversion;
};

/**
 * Reads the finished MP4 back and compares it with the original, so that a cut-off or
 * unreadable file is never handed over as finished.
 */
export const verify = async (source, info, expected) => {
	const input = new Input({ source, formats: ALL_FORMATS });
	try {
		const video = await input.getPrimaryVideoTrack();
		const audio = await input.getAudioTracks();
		const lengths = [];
		for (const t of [video, ...audio]) {
			if (t) lengths.push((await t.getDurationFromMetadata()) ?? (await t.computeDuration()));
		}
		const length = Math.max(0, ...lengths);
		return {
			ok: !!video === expected.video && audio.length === expected.audio
				&& length > info.duration - Math.max(3, info.duration * 0.01),
			length,
			audio: await Promise.all(audio.map(async a => ({ codec: await a.getCodec(), channels: await a.getNumberOfChannels() }))),
		};
	} finally {
		input.dispose();
	}
};

export { ConversionCanceledError };
