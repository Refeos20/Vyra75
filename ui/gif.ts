// Grow on demand so short clips only allocate a small output buffer.
export class GifWriter {
	private bytes = new Uint8Array(256 * 1024);
	private reserve(n: number) {
		const limit = 125 * 1024 * 1024;
		if (this.pos + n > limit) throw Error("Converted GIF exceeds 125 MB.");
		if (this.pos + n <= this.bytes.length) return;
		const next = new Uint8Array(Math.min(limit, this.bytes.length * 2));
		next.set(this.bytes);
		this.bytes = next;
	}
	private pos = 0;
	private codes = new Int32Array(8192);
	private keys = new Int32Array(8192);
	private histogram = new Uint32Array(32768);
	private lookup = new Uint8Array(32768);
	private pixels: Uint8Array;
	constructor(
		private width: number,
		private height: number,
	) {
		this.pixels = new Uint8Array(width * height);
		this.write(...new TextEncoder().encode("GIF89a"));
		this.word(width);
		this.word(height);
		this.write(112, 0, 0);
		this.write(
			33,
			255,
			11,
			...new TextEncoder().encode("NETSCAPE2.0"),
			3,
			1,
			0,
			0,
			0,
		);
	}
	private byte(x: number) {
		if (this.pos >= this.bytes.length) this.reserve(1);
		this.bytes[this.pos++] = x;
	}
	private write(...values: number[]) {
		for (const x of values) this.byte(x);
	}
	private word(x: number) {
		this.write(x, x >> 8);
	}
	private palette(data: Uint8ClampedArray) {
		const hist = this.histogram;
		hist.fill(0);
		const colors: number[] = [];
		const index = (i: number) =>
			((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
		for (let i = 0; i < data.length; i += 4) {
			const c = index(i);
			if (hist[c]++ === 0) colors.push(c);
		}
		// Median cut by the widest weighted channel. Each color maps to exactly one box.
		const split = (lo: number, hi: number, start: number, size: number) => {
			if (hi <= lo) return;
			let r0 = 32,
				g0 = 32,
				b0 = 32,
				r1 = 0,
				g1 = 0,
				b1 = 0,
				r = 0,
				g = 0,
				b = 0,
				total = 0;
			for (let i = lo; i < hi; i++) {
				const c = colors[i],
					red = c >> 10,
					green = (c >> 5) & 31,
					blue = c & 31,
					n = hist[c];
				total += n;
				r += red * n;
				g += green * n;
				b += blue * n;
				r0 = Math.min(r0, red);
				r1 = Math.max(r1, red);
				g0 = Math.min(g0, green);
				g1 = Math.max(g1, green);
				b0 = Math.min(b0, blue);
				b1 = Math.max(b1, blue);
			}
			if (size === 1 || hi - lo === 1) {
				const scale = 255 / (31 * total);
				const at = this.pos + start * 3;
				this.bytes[at] = Math.round(r * scale);
				this.bytes[at + 1] = Math.round(g * scale);
				this.bytes[at + 2] = Math.round(b * scale);
				for (let i = lo; i < hi; i++) this.lookup[colors[i]] = start;
				return;
			}
			const shift =
				(g1 - g0) * 1.2 >= Math.max(r1 - r0, b1 - b0)
					? 5
					: r1 - r0 >= b1 - b0
						? 10
						: 0;
			const threshold =
				shift === 5 ? g / total : shift === 10 ? r / total : b / total;
			let mid = lo;
			for (let i = lo; i < hi; i++) {
				const c = colors[i];
				if (((c >> shift) & 31) < threshold) {
					colors[i] = colors[mid];
					colors[mid++] = c;
				}
			}
			split(lo, mid, start, size / 2);
			split(mid, hi, start + size / 2, size / 2);
		};
		split(0, colors.length, 0, 256);
		this.pos += 768;
		for (let i = 0; i < this.pixels.length; i++)
			this.pixels[i] = this.lookup[index(4 * i)];
	}
	frame(data: Uint8ClampedArray, delay: number) {
		if (data.length !== this.pixels.length * 4)
			throw Error("Invalid frame size");
		this.write(33, 249, 4, 4);
		this.word(delay);
		this.write(0, 0, 44, 0, 0, 0, 0);
		this.word(this.width);
		this.word(this.height);
		this.byte(135);
		this.reserve(768);
		this.palette(data);
		// GIF LZW. Emit sub-block lengths in place and reset at 12 bits.
		this.byte(8);
		let block = this.pos;
		this.byte(0);
		let width = 9,
			next = 258,
			bits = 0,
			used = 0;
		const emit = (code: number) => {
			bits |= code << used;
			used += width;
			while (used >= 8) {
				this.byte(bits);
				bits >>>= 8;
				used -= 8;
				if (this.pos - block === 256) {
					this.bytes[block] = 255;
					block = this.pos;
					this.byte(0);
				}
			}
		};
		this.keys.fill(-1);
		emit(256);
		let prefix = this.pixels[0];
		for (let i = 1; i < this.pixels.length; i++) {
			const suffix = this.pixels[i],
				key = (prefix << 8) | suffix;
			let k = Math.imul(key, 0x9e3779b1) >>> 19;
			while (this.keys[k] !== -1 && this.keys[k] !== key) k = (k + 1) & 8191;
			if (this.keys[k] === key) {
				prefix = this.codes[k];
				continue;
			}
			emit(prefix);
			if (next === 1 << width && width < 12) width++;
			if (next < 4096) {
				this.keys[k] = key;
				this.codes[k] = next++;
			} else {
				emit(256);
				width = 9;
				next = 258;
				this.keys.fill(-1);
			}
			prefix = suffix;
		}
		emit(prefix);
		if (next === 1 << width && width < 12) width++;
		emit(257);
		if (used) this.byte(bits);
		this.bytes[block] = this.pos - block - 1;
		if (this.pos > block + 1) this.byte(0);
	}
	finish() {
		this.byte(59);
		return this.bytes.slice(0, this.pos);
	}
}
