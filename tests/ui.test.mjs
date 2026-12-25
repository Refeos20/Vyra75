import assert from "node:assert/strict";
import test from "node:test";
import { bounds, time, visualContrast } from "../dist/main.js";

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

test("power widens differences around a stable midpoint in both channels", () => {
	const samples = Float32Array.from([0.49, 0.49, 0.5625, 0.5625, 0.64, 0.64]);
	const result = new Float32Array(samples.length);
	visualContrast(samples, 0, result);
	assert.ok(result[4] - result[0] < 0.1);
	const middle = result[2];
	visualContrast(samples, 100, result);
	assert.ok(result[4] - result[0] > 0.9);
	assert.ok(Math.abs(result[2] - middle) < 0.001);
	const max = result.slice();
	visualContrast(samples, 250, result);
	assert.deepEqual(result, max);
	samples.fill(0);
	visualContrast(samples, 100, result);
	assert.ok(result.every((v) => v === 0));
});
test("GIF speed modifies delays without changing the saved file",async()=>{
 const {retime}=await import("../dist/retime.js");
 const source=new Uint8Array(23);source.set([33,249,4,0,10,0,0,0,59],13);
 assert.equal(retime(source,2)[17],5);
 assert.equal(retime(source,0.5)[17],20);
 assert.equal(source[17],10);
});
import {parseCue,cueText,activeCue} from "../dist/timing.js";
test("lyric timestamps survive edits, seeking, reordering and untimed blocks",()=>{
for(const ms of [0,1,59999,60001,3700911])assert.equal(parseCue(cueText(ms)),ms);
assert.equal(parseCue("1:60"),undefined);
assert.equal(parseCue("7.5"),7500);
assert.equal(parseCue(""),null);
const blocks=[["","",7000],["","",null],["","",1000]];
assert.equal(activeCue(blocks,0),-1);
assert.equal(activeCue(blocks,7000),0);
assert.equal(activeCue(blocks,6999),2);
})
import {rank} from "../dist/matching.js";
test("local suggestions prioritize matching artist and title and ignore video labels",()=>{
const songs=[{id:1,tags:{title:"Example",artist:"Someone"}},{id:2,tags:{title:"Example",artist:"Author"}}];
assert.equal(rank(songs,"Example (official video)","Author")[0].id,2);
assert.equal(rank(songs,"Unrelated","Author")[0].score,0);
});
