// Writes the MP4 piece by piece to the browser's own storage, so a big movie never has to fit in memory.
let handle = null;
self.onmessage = async ({ data: m }) => {
	try {
		if (m.type === 'open') {
			const root = await navigator.storage.getDirectory();
			const file = await root.getFileHandle(m.name, { create: true });
			handle = await file.createSyncAccessHandle();
			handle.truncate(0);
		} else if (m.type === 'write') {
			let done = 0;
			while (done < m.data.byteLength) {
				const n = handle.write(m.data.subarray(done), { at: m.position + done });
				if (!n) throw new DOMException('No space left', 'QuotaExceededError');
				done += n;
			}
		} else if (m.type === 'close') {
			handle?.flush();
			handle?.close();
			handle = null;
		}
		self.postMessage({ id: m.id });
	} catch (e) {
		self.postMessage({ id: m.id, error: { name: e.name, message: e.message } });
	}
};
