// Precompute the spiral disk once per build. WebView2 only animates transforms.
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

let seed = 752636;
function random() {
	seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
	return seed / 4294967296;
}
const grid = Float32Array.from({ length: 65536 }, () => random() - 0.5);
const value = (x, y) => grid[(x & 255) + ((y & 255) << 8)];
const ease = (v) => v * v * (3 - 2 * v);
const mix = (a, b, t) => a + (b - a) * t;
function noise(x, y) {
	const i = Math.floor(x),
		j = Math.floor(y),
		u = ease(x - i),
		v = ease(y - j);
	return mix(
		mix(value(i, j), value(i + 1, j), u),
		mix(value(i, j + 1), value(i + 1, j + 1), u),
		v,
	);
}
function clouds(x, y) {
	let density = 0;
	for (let f = 4, a = 1; f <= 512; f *= 2, a *= 0.72)
		density += noise(x * f, y * f) * a;
	return density;
}
const size = 1152;
const stride = 1 + 3 * size;
const raw = Buffer.alloc(size * stride);
const square = (v) => v * v;
for (let j = 0; j < size; j++)
	for (let i = 0; i < size; i++) {
		const x = (i * 2) / size - 1,
			y = (j * 2) / size - 1;
		const r = Math.sqrt(x * x + y * y);
		if (r >= 1) continue;
		const a = Math.atan2(y, x) + 3.9 * Math.log(0.12 + r);
		const swirl = a + noise(4 * x, 4 * y) * 0.55;
		const u = r * Math.cos(swirl),
			v = r * Math.sin(swirl);
		const dust = clouds(u, v);
		const lanes = clouds(x + 3, y + 1);
		const arm = 0.5 + 0.5 * Math.cos(2 * swirl + 1.3 * dust + 0.6 * lanes);
		const knots = 0.5 + 0.5 * Math.cos(5 * swirl + lanes * 2.7 + 0.9);
		const density =
			(0.11 + 0.74 * arm ** 3 + 0.26 * knots ** 4) *
			Math.exp(1.55 * dust + 0.8 * lanes);
		const falloff = (1 - ease(r)) * Math.exp(-1.3 * r);
		const grain = 0.62 + random() * 0.76;
		const fog = falloff * density * grain;
		const core = 270 * Math.exp(-r * 13) + 240 * Math.exp(-square(r * 30));
		const glow = falloff * 21;
		const star =
			random() < 0.046 * falloff * (0.45 + density) ? random() ** 3 * 235 : 0;
		const cluster = Math.max(0, lanes - 0.18) * fog;
		const index = j * stride + i * 3 + 1;
		raw[index] = Math.min(
			255,
			core * 1.3 + glow * 1.7 + fog * 135 + cluster * 100 + star,
		);
		raw[index + 1] = Math.min(
			255,
			core * 1.05 + glow + fog * 89 + cluster * 35 + star,
		);
		raw[index + 2] = Math.min(255, core + glow * 2.6 + fog * 201 + star);
	}
function word(n) {
	const data = Buffer.alloc(4);
	data.writeUInt32BE(n);
	return data;
}
function chunk(type, bytes) {
	const body = Buffer.concat([Buffer.from(type), bytes]);
	return Buffer.concat([word(bytes.length), body, word(crc32(body))]);
}
writeFileSync(
	"dist/galaxy.png",
	Buffer.concat([
		Buffer.from("89504e470d0a1a0a", "hex"),
		chunk(
			"IHDR",
			Buffer.concat([word(size), word(size), Buffer.from([8, 2, 0, 0, 0])]),
		),
		chunk("IDAT", deflateSync(raw)),
		chunk("IEND", Buffer.alloc(0)),
	]),
);
