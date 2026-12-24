import assert from "node:assert/strict";
import test from "node:test";
import { bounds, time } from "../dist/main.js";

test("playback clock", () => assert.equal(time(125.8), "2:05"));
test("square crop stays filled at zoom and pan extremes", () => {
	for (const [w, h] of [
		[1200, 300],
		[300, 1200],
		[800, 800],
	])
		for (const z of [1, 2, 4])
			for (const offset of [-9000, 9000]) {
				const box = bounds(w, h, z, offset, -offset);
				assert.ok(
					box.x <= 0 &&
						box.y <= 0 &&
						box.x + box.w >= 512 &&
						box.y + box.h >= 512,
				);
			}
});
