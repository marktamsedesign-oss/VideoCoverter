// Minimal reader for the track list of an MKV file. The conversion library only reports picture
// and sound tracks, so this finds subtitles, to be able to tell the user they are left out.

const ID = { EBML: 0x1a45dfa3, SEGMENT: 0x18538067, TRACKS: 0x1654ae6b, ENTRY: 0xae, CLUSTER: 0x1f43b675 };

const readVint = (view, pos, keepMarker) => {
	if (pos >= view.byteLength) return null;
	const first = view.getUint8(pos);
	if (first === 0) return null;
	const length = Math.clz32(first) - 23;
	if (pos + length > view.byteLength) return null;
	let value = keepMarker ? first : first & (0xff >> length);
	let unknown = !keepMarker && value === (0xff >> length);
	for (let i = 1; i < length; i++) {
		const b = view.getUint8(pos + i);
		if (b !== 0xff) unknown = false;
		value = value * 256 + b;
	}
	return { value, length, unknown };
};

const readHeader = async (blob, pos) => {
	const view = new DataView(await blob.slice(pos, pos + 12).arrayBuffer());
	const id = readVint(view, 0, true);
	const size = id && readVint(view, id.length, false);
	if (!size) return null;
	return { id: id.value, size: size.unknown ? Infinity : size.value, start: pos + id.length + size.length };
};

const parseEntries = (buffer) => {
	const view = new DataView(buffer);
	const text = (s, n) => new TextDecoder().decode(new Uint8Array(buffer, s, n)).replace(/\0+$/, '');
	const walk = (pos, end, visit) => {
		while (pos < end) {
			const id = readVint(view, pos, true);
			const size = id && readVint(view, pos + id.length, false);
			if (!size) return;
			const start = pos + id.length + size.length;
			if (start + size.value > end) return;
			visit(id.value, start, size.value);
			pos = start + size.value;
		}
	};
	const tracks = [];
	walk(0, buffer.byteLength, (id, s, n) => {
		if (id !== ID.ENTRY) return;
		const track = { type: 0, codecId: '', language: 'eng', name: '' };
		walk(s, s + n, (cid, cs, cn) => {
			if (cid === 0x83) track.type = view.getUint8(cs);
			else if (cid === 0x86) track.codecId = text(cs, cn);
			else if (cid === 0x22b59c) track.language = text(cs, cn);
			else if (cid === 0x536e) track.name = text(cs, cn);
		});
		tracks.push(track);
	});
	return tracks;
};

/** Track list of an MKV/WebM file, or [] when it isn't one or the list can't be read. */
export const listMkvTracks = async (blob) => {
	try {
		const ebml = await readHeader(blob, 0);
		if (ebml?.id !== ID.EBML) return [];
		const segment = await readHeader(blob, ebml.start + ebml.size);
		if (segment?.id !== ID.SEGMENT) return [];
		let pos = segment.start;
		for (let i = 0; i < 200 && pos < blob.size; i++) {
			const el = await readHeader(blob, pos);
			if (!el || el.id === ID.CLUSTER) return [];
			if (el.id === ID.TRACKS) {
				return parseEntries(await blob.slice(el.start, el.start + Math.min(el.size, 4e6)).arrayBuffer());
			}
			pos = el.start + el.size;
		}
	} catch { /* Only used for an extra notice */ }
	return [];
};
