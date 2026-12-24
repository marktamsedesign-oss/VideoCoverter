// AC-3 and DTS to AAC with only the bundled codecs, as in a browser without its own AAC encoder.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { BlobSource, BufferTarget } from 'mediabunny';
import { analyze, createConversion, verify } from '../src/convert.js';
const [dir, out] = process.argv.slice(2);
for (const n of ['h265_ac3_51', 'h265_eac3_51', 'h264_dts_51']) {
	const info = await analyze(new BlobSource(new Blob([readFileSync(`${dir}/${n}.mkv`)])));
	const target = new BufferTarget();
	const c = await createConversion(info, { picture: 'keep', sound: 'stereo', left: 0.5, right: 1, audioIndex: 'all' }, target, { fastStart: 'in-memory' });
	await c.execute();
	writeFileSync(`${out}/wasm_${n}.mp4`, Buffer.from(target.buffer));
	const v = await verify(new BlobSource(new Blob([target.buffer])), info, { video: true, audio: 1 });
	const rms = ['0', '1'].map(ch => /RMS level dB: (\S+)/.exec(execFileSync('sh', ['-c', `ffmpeg -hide_banner -i ${out}/wasm_${n}.mp4 -af "atrim=1:5,pan=mono|c0=c${ch},astats=measure_perchannel=none" -f null - 2>&1`]).toString())[1]);
	console.log(n, 'verified', v.ok, JSON.stringify(v.audio), 'left/right dB', rms.join(' / '), Math.abs(rms[1] - rms[0] - 6.02) < 0.3 ? 'ok' : 'FAIL');
}
process.exit(0);
