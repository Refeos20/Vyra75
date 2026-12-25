// Walk GIF blocks, never scan compressed pixel bytes for extension markers.
// The source buffer is left intact for saving and resetting to 1x.
export function retime(source: Uint8Array, speed: number) {
	if (speed === 1) return source;
	const copy = source.slice();
	const palette = (flags: number) => (flags & 128 ? 6 << (flags & 7) : 0);
	let i = 13 + palette(copy[10]);
	while (i < copy.length) {
		const tag = copy[i];
		if (tag === 59) break;
		if (tag === 33) {
			if (copy[i + 1] === 249 && copy[i + 2] === 4) {
				const delay = copy[i + 4] + 256 * copy[i + 5];
				const ticks = Math.min(
					65535,
					Math.max(2, Math.round((delay < 2 ? 10 : delay) / speed)),
				);
				copy[i + 4] = ticks & 255;
				copy[i + 5] = ticks >> 8;
			}
			i += 2;
		} else if (tag === 44) i += 11 + palette(copy[i + 9]);
		else break;
		while (i < copy.length) {
			const size = copy[i++];
			if (!size) break;
			i += size;
		}
	}
	return copy;
}
