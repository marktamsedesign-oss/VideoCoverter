// Converts sample MKVs with the same code as the page (Node stands in for the browser's own
// picture encoder) and checks the results with ffprobe/ffmpeg.
// Usage: node test/run.js <sample folder> <output folder>
import { execFileSync } from 'node:child_process';
import { openSync, writeSync, closeSync, openAsBlob, statSync, readFileSync } from 'node:fs';
import { BlobSource, StreamTarget } from 'mediabunny';
import { registerMediabunnyServer } from '@mediabunny/server';
import { analyze, createConversion, plan } from '../src/convert.js';
import { listMkvTracks } from '../src/mkv-tracks.js';

registerMediabunnyServer();
const [inDir, outDir] = process.argv.slice(2);

const probe = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]));
const videoHash = file => execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'md5', '-'])
	.toString().trim();
/** Level in dB of one tone in one channel. */
const level = (file, stream, channel, hz) => {
	const out = execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${file}" -map 0:a:${stream} -af "atrim=1:5,pan=mono|c0=c${channel},`
		+ `bandpass=f=${hz}:width_type=h:w=40,bandpass=f=${hz}:width_type=h:w=40,astats=measure_perchannel=none" -f null - 2>&1`]).toString();
	const m = /RMS level dB: (\S+)/.exec(out);
	return m[1] === '-inf' ? -Infinity : Number(m[1]);
};
const moovFirst = (file) => {
	const buf = readFileSync(file);
	return buf.indexOf('moov') < buf.indexOf('mdat');
};

const base = { picture: 'keep', sound: 'stereo', left: 1, right: 1, audioIndex: 'all' };
let failures = 0;
const check = (name, ok, detail = '') => {
	if (!ok) failures++;
	console.log(`   ${ok ? 'ok  ' : 'FAIL'} ${name} ${detail}`);
};

export const convert = async (name, settings, suffix = '') => {
	const file = `${inDir}/${name}.mkv`;
	const out = `${outDir}/${name}${suffix}.mp4`;
	const blob = await openAsBlob(file);
	const info = await analyze(new BlobSource(blob));
	const s = { ...base, ...settings };
	const p = await plan(info, s);
	const fd = openSync(out, 'w');
	const target = new StreamTarget(new WritableStream({
		write: ({ data, position }) => { writeSync(fd, data, 0, data.byteLength, position); },
	}), { chunked: true });
	const conversion = await createConversion(info, s, target, { fastStart: 'reserve' });
	const t0 = performance.now();
	await conversion.execute();
	closeSync(fd);
	const r = probe(out);
	const v = r.streams.find(x => x.codec_type === 'video');
	const a = r.streams.filter(x => x.codec_type === 'audio');
	console.log(`\n${name}${suffix} -> ${r.format.format_name.split(',')[1]}, ${v?.codec_name} ${v?.codec_tag_string} ${v?.profile}@${v?.level} ${v?.width}x${v?.height} ${v?.pix_fmt}; `
		+ a.map(x => `${x.codec_name} ${x.channels}ch ${x.sample_rate} ${x.tags?.language ?? ''}`).join(' | ')
		+ ` (${Math.round(performance.now() - t0)} ms, ${statSync(file).size} -> ${statSync(out).size} bytes)`);
	check('plan', true, JSON.stringify({ picture: p.picture?.action, sound: p.sound.map(x => x.action) }));
	check('table at start of file', moovFirst(out));
	const inDur = Number(probe(file).format.duration);
	check('length kept', Math.abs(Number(r.format.duration) - inDur) < 0.15, `${inDur} -> ${r.format.duration}`);
	return { file, out, v, a, blob, info };
};

const sameVideo = r => check('picture identical', videoHash(r.file) === videoHash(r.out));
const near = (x, y, tol = 1.5) => Math.abs(x - y) <= tol;

const cases = {
	async mono() {
		const r = await convert('h264_aac_mono');
		sameVideo(r);
		const [l, ri] = [level(r.out, 0, 0, 440), level(r.out, 0, 1, 440)];
		check('mono in both speakers', r.a[0].channels === 2 && near(l, ri, 0.2) && l > -40, `L ${l} R ${ri}`);
		const original = level(r.file, 0, 0, 440);
		check('same loudness as before', near(l, original, 0.5), `${original} -> ${l}`);
	},
	async balance() {
		const r0 = await convert('h264_aac_mono', {}, '_ref');
		const r = await convert('h264_aac_mono', { left: 0.5, right: 1.5 }, '_L50_R150');
		sameVideo(r);
		const dl = level(r.out, 0, 0, 440) - level(r0.out, 0, 0, 440);
		const dr = level(r.out, 0, 1, 440) - level(r0.out, 0, 1, 440);
		check('left halved (-6.0 dB)', near(dl, -6.02, 0.3), dl.toFixed(2));
		check('right up half (+3.5 dB)', near(dr, 3.52, 0.3), dr.toFixed(2));
		const m = await convert('h264_aac_stereo', { right: 0 }, '_R0');
		check('right muted', level(m.out, 0, 1, 880) < -80 && level(m.out, 0, 0, 440) > -40);
	},
	async stereo() {
		const r = await convert('h264_aac_stereo');
		sameVideo(r);
		check('sound copied', r.a[0].codec_name === 'aac');
		const s = await convert('h264_aac_stereo', { sound: 'same' }, '_same');
		check('both sides have both tones', [0, 1].every(c => [440, 880].every(f => level(s.out, 0, c, f) > -45)));
	},
	async surround() {
		for (const n of ['h265_ac3_51', 'h265_eac3_51', 'h264_dts_51', 'h264_flac_71']) {
			const r = await convert(n);
			sameVideo(r);
			const L = [440, 880, 1320].map(f => level(r.out, 0, 0, f));
			const R = [440, 880, 1320].map(f => level(r.out, 0, 1, f));
			check('left stays left, right stays right', L[0] - R[0] > 25 && R[1] - L[1] > 25, `L ${L} R ${R}`);
			check('centre (speech) in both, 3 dB lower', near(L[2], R[2], 0.5) && near(L[2] - L[0], -3, 1));
		}
		const k = await convert('h265_ac3_51', { sound: 'keep' }, '_keep');
		check('original surround kept', k.a[0].codec_name === 'ac3' && k.a[0].channels === 6);
	},
	async wide() {
		for (const n of ['h264_aac_mono', 'h264_aac_stereo', 'h265_ac3_51', 'h264_dts_51', 'h264_flac_71']) {
			const plain = await convert(n, {}, '_plain');
			const r = await convert(n, { sound: 'wide', strength: 0.7 }, '_wide');
			sameVideo(r);
			const measure = (f, mix) => Number(/RMS level dB: (\S+)/.exec(execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${f}" -af "atrim=2:5,pan=mono|c0=${mix},astats=measure_perchannel=none" -f null - 2>&1`]).toString())[1].replace('-inf', '-200'));
			const [M, S] = ['0.5*c0+0.5*c1', '0.5*c0-0.5*c1'];
			const peak = Number(/max_volume: (\S+)/.exec(execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${r.out}" -af volumedetect -f null - 2>&1`]).toString())[1]);
			check('AAC stereo', r.a[0].codec_name === 'aac' && r.a[0].channels === 2);
			// The stereo sample has nothing in common between left and right, so there is little left to widen
			check('wider', measure(r.out, S) > measure(plain.out, S) + (n === 'h264_aac_stereo' ? 1 : 1.5), `side ${measure(plain.out, S)} -> ${measure(r.out, S)} dB`);
			check('mono sum as before', near(measure(r.out, M), measure(plain.out, M), 0.2), `${measure(plain.out, M)} -> ${measure(r.out, M)} dB`);
			check('no clipping', peak < 0, `peak ${peak} dB`);
		}
	},
	async tvsafe() {
		for (const n of ['h265_ac3_51', 'h265_10bit_opus', 'vp9_vorbis', 'h264_1440p']) {
			const r = await convert(n, { picture: 'tv' }, '_tv');
			check('H.264 8-bit, 1080p or smaller', r.v.codec_name === 'h264' && r.v.pix_fmt === 'yuv420p' && r.v.height <= 1080);
			check('AAC stereo', r.a[0].codec_name === 'aac' && r.a[0].channels === 2);
			const ssim = execFileSync('sh', ['-c', `ffmpeg -hide_banner -i "${r.out}" -i "${r.file}" -lavfi "[1:v]scale=${r.v.width}:${r.v.height},format=yuv420p[b];[0:v][b]ssim" -f null - 2>&1 | grep -o "All:[0-9.]*"`]).toString().trim();
			check('looks like the original', Number(ssim.slice(4)) > 0.9, ssim);
		}
		const already = await convert('h264_aac_mono', { picture: 'tv' }, '_tv');
		sameVideo(already);
	},
	async tracks() {
		const r = await convert('h264_two_audio_subs');
		check('both sound tracks, languages kept', r.a.length === 2 && r.a[0].tags.language === 'jpn' && r.a[1].tags.language === 'eng');
		const subs = (await listMkvTracks(r.blob)).filter(t => t.type === 17);
		check('subtitles noticed', subs.length === 1 && subs[0].codecId === 'S_TEXT/UTF8', JSON.stringify(subs));
		const one = await convert('h264_two_audio_subs', { audioIndex: 1 }, '_one');
		check('only chosen track', one.a.length === 1 && level(one.out, 0, 0, 880) > -40);
	},
	async odd() {
		const n = await convert('h264_no_sound');
		sameVideo(n);
		const t = await convert('h264_truehd');
		check('TrueHD reported', t.a.length === 0 || t.a[0].channels === 2, `kept: ${t.a.length}`);
		const x = await analyze(new BlobSource(await openAsBlob(`${inDir}/xvid_mp3.mkv`)));
		check('Xvid reported as not possible', (await plan(x, base)).picture.action === 'impossible', x.video.internalId);
		let code;
		try { await analyze(new BlobSource(new Blob(['not a video at all']))); } catch (e) { code = e.code; }
		check('junk file refused', code === 'unreadable');
	},
};

const wanted = process.argv[4]?.split(',') ?? Object.keys(cases);
for (const name of wanted) {
	try { await cases[name](); } catch (e) { failures++; console.log(`   FAIL ${name} threw`, e); }
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
