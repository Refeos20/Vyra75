import "./galaxy.mjs";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

for (const name of ["index.html", "style.css"])
	copyFileSync(`ui/${name}`, `dist/${name}`);
// Windows ICO with one 32-bit DIB.
const icon = Buffer.alloc(22 + 40 + 4096 + 128);
icon.set([0, 0, 1, 0, 1, 0, 32, 32, 0, 0, 1, 0, 32, 0]);
icon.writeUInt32LE(icon.length - 22, 14);
icon.writeUInt32LE(22, 18);
icon.set([40, 0, 0, 0, 32, 0, 0, 0, 64, 0, 0, 0, 1, 0, 32, 0], 22);
for (let y = 0; y < 32; y++)
	for (let x = 0; x < 32; x++) {
		const mark =
			y >= 6 && y < 26 && Math.abs(Math.abs(x - 15.5) - (y - 5) * 0.43) < 2.6;
		icon.set(
			mark ? [255, 153, 183, 255] : [31, 15, 17, 255],
			62 + 4 * (32 * y + x),
		);
	}
mkdirSync("src-tauri/icons", { recursive: true });
writeFileSync("src-tauri/icons/icon.ico", icon);
