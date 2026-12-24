// Three ways to receive the MP4 while it is being written. All give back { target, finish, discard }.
import { BufferTarget, StreamTarget } from 'mediabunny';

const PREFIX = 'mkv-to-mp4-';
const isPhone = () => navigator.userAgentData?.mobile
	?? (/Android|iPhone|iPad/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform)));

/** Big files in desktop Chrome/Edge: straight into a file the person picks. */
const toPickedFile = async (fileName) => {
	const handle = await showSaveFilePicker({
		suggestedName: fileName,
		types: [{ description: 'MP4 video', accept: { 'video/mp4': ['.mp4'] } }],
	});
	const writable = await handle.createWritable();
	return {
		kind: 'picked',
		fastStart: 'reserve',
		// Not handed over directly: stopping a conversion closes its target, which would save half a movie
		target: new StreamTarget(new WritableStream({ write: chunk => writable.write(chunk) }), { chunked: true }),
		finish: async () => {
			await writable.close();
			return handle.getFile();
		},
		discard: async () => {
			await writable.abort().catch(() => {});
			try {
				// The save window makes an empty file. Never touch one that already had something in it.
				if ((await handle.getFile()).size === 0) await handle.remove?.();
			} catch { /* Already gone */ }
		},
	};
};

/** Everything else: into the browser's storage first, then saved with a tap. */
const toBrowserStorage = async (fileName) => {
	const name = `${PREFIX}${Date.now()}.mp4`;
	const worker = new Worker(new URL('store-worker.js', import.meta.url));
	const waiting = new Map();
	let nextId = 0;
	const failAll = (e) => { for (const w of waiting.values()) w.reject(e); waiting.clear(); };
	worker.onmessage = ({ data }) => {
		const w = waiting.get(data.id);
		waiting.delete(data.id);
		if (data.error) w?.reject(new DOMException(data.error.message, data.error.name));
		else w?.resolve();
	};
	worker.onerror = e => failAll(new Error(e.message || 'Storage worker failed'));
	const call = (message, transfer) => new Promise((resolve, reject) => {
		const id = nextId++;
		waiting.set(id, { resolve, reject });
		worker.postMessage({ ...message, id }, transfer);
	});
	const remove = async () => {
		const root = await navigator.storage.getDirectory();
		await root.removeEntry(name).catch(() => {});
	};
	try {
		await call({ type: 'open', name });
	} catch (e) {
		worker.terminate();
		await remove().catch(() => {});
		throw e;
	}
	return {
		kind: 'storage',
		fastStart: 'reserve',
		target: new StreamTarget(new WritableStream({
			write: ({ data, position }) => {
				const copy = data.slice();
				return call({ type: 'write', data: copy, position }, [copy.buffer]);
			},
		}), { chunked: true, chunkSize: 4 * 2 ** 20 }),
		finish: async () => {
			await call({ type: 'close' });
			worker.terminate();
			const root = await navigator.storage.getDirectory();
			const file = await (await root.getFileHandle(name)).getFile();
			return new File([file], fileName, { type: 'video/mp4' });
		},
		discard: async () => {
			await Promise.race([call({ type: 'close' }), new Promise(r => setTimeout(r, 2000))]).catch(() => {});
			worker.terminate();
			await remove();
		},
	};
};

/** Last resort, for example private browsing: in memory. */
const toMemory = (fileName) => {
	const target = new BufferTarget();
	return {
		kind: 'memory',
		fastStart: 'in-memory',
		target,
		finish: async () => new File([target.buffer], fileName, { type: 'video/mp4' }),
		discard: async () => {},
	};
};

const MEMORY_LIMIT = 1e9;
/** From this size on, a computer writes straight to the chosen file, so the movie isn't stored twice. */
const PICK_FROM = 1e9;

/** Call straight from the click: the file picker needs it. */
export const openDestination = async (fileName, sourceSize) => {
	if (sourceSize >= PICK_FROM && 'showSaveFilePicker' in window && !isPhone()) return toPickedFile(fileName);
	let estimate = null;
	try {
		estimate = await navigator.storage.estimate();
	} catch { /* Not available */ }
	if (estimate?.quota && estimate.quota - estimate.usage < sourceSize * 1.05) {
		throw Object.assign(new Error('Not enough space'), { code: 'space' });
	}
	try {
		return await toBrowserStorage(fileName);
	} catch {
		if (sourceSize > MEMORY_LIMIT) throw Object.assign(new Error('Too big for memory'), { code: 'memory' });
		return toMemory(fileName);
	}
};

/** Removes leftovers from earlier visits that were closed before finishing. */
export const cleanUp = async (maxAgeMs = 2 * 3600e3) => {
	try {
		const root = await navigator.storage.getDirectory();
		for await (const name of root.keys()) {
			if (name.startsWith(PREFIX) && Date.now() - parseInt(name.slice(PREFIX.length), 10) > maxAgeMs) {
				await root.removeEntry(name).catch(() => {});
			}
		}
	} catch { /* Not available */ }
};
