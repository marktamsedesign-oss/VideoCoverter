// Sound/picture timing, late-starting sound, and a file over 4 GB with memory use.
import { execFileSync } from 'node:child_process';
import { openSync, writeSync, closeSync, statSync, existsSync } from 'node:fs';
import { FilePathSource, StreamTarget } from 'mediabunny';
import { registerMediabunnyServer } from '@mediabunny/server';
import { analyze, createConversion } from '../src/convert.js';
registerMediabunnyServer();
const [dir, what] = process.argv.slice(2);
const sh = c => execFileSync('sh', ['-c', c]).toString();
// FilePathSource, because Node's file blobs wrap around at 4 GB (browsers' don't)
const run = async (file, out, settings = {}) => {
	const info = await analyze(new FilePathSource(file));
	const fd = openSync(out, 'w');
	const target = new StreamTarget(new WritableStream({ write: ({ data, position }) => { writeSync(fd, data, 0, data.byteLength, position); } }), { chunked: true });
	const c = await createConversion(info, { picture: 'keep', sound: 'stereo', left: 1, right: 1, audioIndex: 'all', ...settings }, target, { fastStart: 'reserve' });
	let peak = 0;
	const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 200);
	const t0 = Date.now();
	await c.execute();
	clearInterval(timer); closeSync(fd);
	return { seconds: (Date.now() - t0) / 1000, peakMB: Math.round(peak / 1e6), MB: Math.round(statSync(out).size / 1e6) };
};
// Beep begins exactly when the white flash begins (3 s)
const onset = f => ({
	beep: Number(/silence_end: (\S+)/.exec(sh(`ffmpeg -hide_banner -i ${f} -af silencedetect=n=-30dB:d=0.3 -f null - 2>&1`))[1]),
	flash: Number(/black_end:(\S+)/.exec(sh(`ffmpeg -hide_banner -i ${f} -vf blackdetect=d=0.3 -an -f null - 2>&1`))[1]),
});
if (what === 'sync') {
	sh(`ffmpeg -v error -y -f lavfi -i "color=black:s=320x180:r=25:d=6,drawbox=c=white:t=fill:enable='gte(t,3)'" -f lavfi -i "sine=1000:d=6:r=48000,volume='gte(t,3)':eval=frame" -c:v libx264 -pix_fmt yuv420p -c:a ac3 ${dir}/sync.mkv`);
	sh(`ffmpeg -v error -y -i ${dir}/sync.mkv -itsoffset 0.7 -i ${dir}/sync.mkv -map 0:v -map 1:a -c copy ${dir}/late.mkv`);
	for (const [n, s] of [['sync', {}], ['sync', { picture: 'tv' }], ['sync', { sound: 'keep' }], ['late', {}], ['late', { sound: 'keep' }],
		['sync', { sound: 'wide', strength: 0.7 }], ['sync', { noise: 0.7, echo: 0.6, tone: [0, 0, 0, 3, 0, 0] }], ['late', { noise: 0.7, sound: 'wide', strength: 1 }]]) {
		await run(`${dir}/${n}.mkv`, `${dir}/${n}.mp4`, s);
		console.log(n, JSON.stringify(s), 'before', onset(`${dir}/${n}.mkv`), 'after', onset(`${dir}/${n}.mp4`));
	}
} else {
	const big = `${dir}/big.mkv`;
	if (!existsSync(big)) sh(`ffmpeg -v error -y -stream_loop 2100 -i ${dir}/h264_1440p.mkv -c copy ${big}`);
	console.log('input MB', Math.round(statSync(big).size / 1e6), sh(`ffprobe -v error -show_entries format=duration -of csv=p=0 ${big}`).trim(), 's');
	console.log(await run(big, `${dir}/big.mp4`, { bigcopy: { sound: 'keep' }, big: {}, bigclean: { noise: 0.7, echo: 0.6, tone: [0, 3, 0, 3, 0, 0], sound: 'wide', strength: 0.7 } }[what]));
	console.log(sh(`ffprobe -v error -show_entries format=duration:stream=codec_name,channels,nb_frames -of compact ${dir}/big.mp4`));
	console.log('plays near the end:', sh(`ffmpeg -v error -ss 4000 -i ${dir}/big.mp4 -t 5 -f null - 2>&1; echo $?`).trim());
}
process.exit(0);
