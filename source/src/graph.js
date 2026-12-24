// The two pictures of the sound: levels by frequency, and the whole video over time.
import { cellHz, hzCell } from './analysis.js';
import { hzText } from './diagnose.js';

const LOWEST = -100; // dB at the bottom of the graph
const CELLS = 200;
const TICKS = [[50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k']];


const colors = () => {
	const style = getComputedStyle(document.documentElement);
	return Object.fromEntries(['ink', 'quiet', 'line', 'accent', 'live'].map(n => [n, style.getPropertyValue(`--${n}`).trim()]));
};

/** Canvas at the screen's sharpness. Returns its context in CSS pixels. */
const prepare = (canvas) => {
	const { width, height } = canvas.getBoundingClientRect();
	const ratio = Math.min(3, window.devicePixelRatio || 1);
	if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
	}
	const g = canvas.getContext('2d');
	g.setTransform(ratio, 0, 0, ratio, 0, 0);
	g.clearRect(0, 0, width, height);
	g.font = '11px system-ui, sans-serif';
	return { g, width, height };
};

const LEFT = 30;
const BOTTOM = 18;

/** Loudest level in each frequency step of the graph, from the browser's live measurement. */
export const liveCells = (analyser, buffer) => {
	analyser.getFloatFrequencyData(buffer);
	const step = analyser.context.sampleRate / analyser.fftSize;
	const cells = new Float32Array(CELLS);
	for (let c = 0; c < CELLS; c++) {
		const from = Math.round(20 * 1000 ** (c / CELLS) / step);
		const to = Math.max(from + 1, Math.round(20 * 1000 ** ((c + 1) / CELLS) / step));
		let max = -200;
		for (let i = from; i < to && i < buffer.length; i++) if (buffer[i] > max) max = buffer[i];
		cells[c] = max + 13.56; // The browser's window shows a full-scale tone at -13.56 dB
	}
	return cells;
};

export const drawSpectrum = (canvas, { average, live, marks, cuts, pointer }) => {
	const { g, width, height } = prepare(canvas);
	const color = colors();
	const w = width - LEFT - 4;
	const h = height - BOTTOM - 6;
	const x = cell => LEFT + cell / CELLS * w;
	const y = level => 6 + Math.min(1, Math.max(0, level / LOWEST)) * h;

	g.strokeStyle = color.line;
	g.fillStyle = color.quiet;
	g.lineWidth = 1;
	g.textAlign = 'right';
	g.textBaseline = 'middle';
	for (let level = 0; level >= LOWEST; level -= 20) {
		g.beginPath(); g.moveTo(LEFT, y(level)); g.lineTo(width - 4, y(level)); g.stroke();
		if (level > LOWEST) g.fillText(String(level), LEFT - 5, Math.max(8, y(level)));
	}
	g.textAlign = 'center';
	g.textBaseline = 'alphabetic';
	for (const [hz, text] of TICKS) {
		if (w < 380 && [100, 2000].includes(hz)) continue;
		g.beginPath(); g.moveTo(x(hzCell(hz)), 6); g.lineTo(x(hzCell(hz)), 6 + h); g.stroke();
		g.fillText(text, x(hzCell(hz)), height - 4);
	}
	const line = (levels) => {
		g.beginPath();
		for (let c = 0; c < CELLS; c++) g[c ? 'lineTo' : 'moveTo'](x(c + 0.5), y(levels[c]));
	};
	if (average) {
		line(average);
		g.lineTo(x(CELLS - 0.5), 6 + h);
		g.lineTo(x(0.5), 6 + h);
		g.closePath();
		g.globalAlpha = 0.25;
		g.fillStyle = color.quiet;
		g.fill();
		g.globalAlpha = 1;
		line(average);
		g.strokeStyle = color.quiet;
		g.lineWidth = 1.5;
		g.stroke();
	}
	if (live) {
		line(live);
		g.strokeStyle = color.accent;
		g.lineWidth = 2;
		g.stroke();
	}
	g.fillStyle = color.live;
	for (const { from, to } of cuts) {
		g.globalAlpha = 0.18;
		g.fillRect(x(hzCell(from)), 6, Math.max(3, x(hzCell(to)) - x(hzCell(from))), h);
		g.globalAlpha = 1;
	}
	g.textAlign = 'left';
	for (const { hz, text } of marks) {
		const at = x(hzCell(hz));
		g.beginPath(); g.moveTo(at, 16); g.lineTo(at - 5, 7); g.lineTo(at + 5, 7); g.fill();
		if (at + 50 < width) g.fillText(text, at + 8, 15);
	}
	if (pointer !== null && pointer !== undefined) {
		g.strokeStyle = color.ink;
		g.lineWidth = 1;
		g.beginPath(); g.moveTo(x(pointer + 0.5), 6); g.lineTo(x(pointer + 0.5), 6 + h); g.stroke();
	}
};

export const cellAt = (canvas, clientX) => {
	const box = canvas.getBoundingClientRect();
	return Math.min(CELLS - 1, Math.max(0, Math.floor((clientX - box.left - LEFT) / (box.width - LEFT - 4) * CELLS)));
};
export const readCell = cell => hzText(cellHz(cell));

/** Dark blue for quiet to yellow for loud, the same in light and dark mode. */
const heat = (v) => {
	const stops = [[9, 16, 34], [24, 58, 104], [16, 122, 126], [120, 184, 92], [252, 226, 110]];
	const p = Math.min(0.9999, Math.max(0, v)) * (stops.length - 1);
	const i = Math.floor(p);
	return stops[i].map((c, k) => c + (stops[i + 1][k] - c) * (p - i));
};
export const drawMap = (canvas, { columns, duration, from, length, now }) => {
	const { g, width, height } = prepare(canvas);
	const color = colors();
	const w = width - LEFT - 4;
	const h = height - BOTTOM - 6;
	if (columns !== drawMap.columns) {
		const picture = document.createElement('canvas');
		picture.width = columns.length;
		picture.height = CELLS;
		const p = picture.getContext('2d');
		const image = p.createImageData(columns.length, CELLS);
		let top = -120;
		for (const c of columns) for (const v of c) if (v > top) top = v;
		columns.forEach((column, cx) => column.forEach((v, cell) => {
			const at = ((CELLS - 1 - cell) * columns.length + cx) * 4;
			image.data.set([...heat(1 + (v - top) / 75), 255], at);
		}));
		p.putImageData(image, 0, 0);
		drawMap.columns = columns;
		drawMap.picture = picture;
	}
	g.imageSmoothingEnabled = false;
	g.drawImage(drawMap.picture, LEFT, 6, w, h);
	g.fillStyle = color.quiet;
	g.textAlign = 'right';
	g.textBaseline = 'middle';
	for (const [hz, text] of [[100, '100'], [1000, '1k'], [10000, '10k']]) g.fillText(text, LEFT - 5, 6 + h * (1 - hzCell(hz) / CELLS));
	g.textBaseline = 'alphabetic';
	const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
	g.textAlign = 'left'; g.fillText('0:00', LEFT, height - 4);
	g.textAlign = 'center'; g.fillText(clock(duration / 2), LEFT + w / 2, height - 4);
	g.textAlign = 'right'; g.fillText(clock(duration), width - 4, height - 4);
	const x = t => LEFT + Math.min(1, t / duration) * w;
	g.strokeStyle = '#fff';
	g.lineWidth = 2;
	g.strokeRect(x(from) + 1, 7, Math.max(6, x(from + length) - x(from)) - 2, h - 2);
	if (now !== null) {
		g.fillStyle = '#fff';
		g.fillRect(x(now) - 1, 6, 2, h);
	}
};
export const timeAt = (canvas, clientX, duration) => {
	const box = canvas.getBoundingClientRect();
	return Math.min(1, Math.max(0, (clientX - box.left - LEFT) / (box.width - LEFT - 4))) * duration;
};
