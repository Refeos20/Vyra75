import { importClip, showClip } from "./clip.js";
import { duckPanel } from "./duck.js";
import { analyzer } from "./lab.js";
import { lyricsPanel } from "./lyrics.js";
import { visualContrast } from "./main.js";
import { tempoPanel } from "./tempo.js";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const { invoke } = window.__TAURI__.core;
const tabs = document.querySelectorAll<HTMLButtonElement>("#tabs button");
const root = document.documentElement;
const controls = ["motion", "rotate", "twinkle", "showSky", "glass", "levels"];
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const active = (key: string) => input(key).checked;
for (const key of controls) {
	input(key).checked = localStorage.getItem(key) !== "false";
	input(key).onchange = () => {
		localStorage.setItem(key, String(active(key)));
		applyEffects();
	};
}
input("allVisuals").onchange = () => {
	for (const k of controls) {
		input(k).checked = active("allVisuals");
		localStorage.setItem(k, String(active(k)));
	}
	applyEffects();
	input("motion").dispatchEvent(new Event("change"));
};
const options = get("options");
function effects(open: boolean) {
	get("effects").hidden = !open;
	options.setAttribute("aria-expanded", String(open));
}
options.onclick = () => effects(get("effects").hidden);
document.addEventListener("pointerdown", (e) => {
	if (!get("fx").contains(e.target as Node)) effects(false);
});
document.addEventListener("keydown", (e) => {
	if (e.key === "Escape") effects(false);
});
function applyEffects() {
	input("allVisuals").checked = controls.every(active);
	input("allVisuals").indeterminate =
		!controls.every(active) && controls.some(active);
	for (const key of controls) root.classList.toggle(`no-${key}`, !active(key));
	for (const key of ["rotate", "twinkle"])
		input(key).disabled =
			!active("motion") || !active("showSky") || reduce.matches;
	refreshMeter();
}
let panel = "visual";
function activate(name: string, preview = false) {
	panel = name;
	duckPanel(name === "duck");
	lyricsPanel(name === "lyrics");
	showClip(name === "loops", preview);
	tempoPanel(
		name === "tempo" ||
			name === "timegrid" ||
			(name === "loops" && input("beatGif").checked),
	);
	if (timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
		void invoke("meter", { enabled: false });
		void invoke("spectrum", { enabled: false });
		bands.fill(0);
		readings.fill(0);
		draw();
	}
	for (const tab of tabs) {
		const id = tab.dataset.panel as string;
		tab.setAttribute("aria-pressed", String(name === id));
		get(id).hidden = name !== id;
	}
	refreshMeter();
}
for (const button of tabs)
	button.onclick = () => activate(button.dataset.panel as string);

input("beatGif").onchange = () => {
	localStorage.setItem("beatGif", String(input("beatGif").checked));
	tempoPanel(input("beatGif").checked);
};
let beforeClip: string | undefined;
export function isClip(paths: string[]) {
	return paths.length === 1 && /\.(gif|mp4|mov|webm|m4v)$/i.test(paths[0]);
}
let dragging: string[] = [];
export function dragTarget(
	type: string,
	paths: string[] = [],
	position?: { x: number; y: number },
) {
	if (paths.length) dragging = paths;
	const files = paths.length ? paths : dragging;
	const inTools = position ? get("tools").getBoundingClientRect() : null;
	const overTools =
		!!position &&
		!!inTools &&
		position.x / devicePixelRatio >= inTools.left &&
		position.x / devicePixelRatio <= inTools.right &&
		position.y / devicePixelRatio >= inTools.top &&
		position.y / devicePixelRatio <= inTools.bottom;
	const gallery = isClip(files) && (/\.gif$/i.test(files[0]) || overTools);
	// WebView2 supplies paths on enter and drop, but not on over.

	const hover = type === "enter" || type === "over";
	const clip = hover && gallery && !document.querySelector("dialog[open]");
	document.body.classList.toggle("drag", hover && !clip);
	document.body.classList.toggle("clipDrag", clip);
	if (clip && beforeClip === undefined) {
		beforeClip = panel;
		if (panel !== "loops") activate("loops", true);
		get("toolPanel").scrollTop = 0;
	} else if (!clip && beforeClip !== undefined) {
		const prior = beforeClip;
		beforeClip = undefined;
		if ((type !== "drop" || !gallery) && prior !== panel) activate(prior);
	}
	if (!hover) dragging = [];
	return gallery;
}
export function dropClip(path: string) {
	if (panel !== "loops") activate("loops", true);
	importClip(path);
}
let playing = false;
let timer: number | undefined;
let sampling = false;
const wave = get<HTMLCanvasElement>("wave");
const ctx = wave.getContext("2d") as CanvasRenderingContext2D;
const mode = get<HTMLSelectElement>("waveMode");
const strength = input("strength");
const readings = new Float32Array(84);
const heights = new Float32Array(readings.length);
let head = 0;
const bands = new Float32Array(42);
mode.value = localStorage.getItem("waveMode") ?? "center";
if (!mode.value) mode.value = "center";
strength.value = localStorage.getItem("strength") ?? "50";
let color = "";
function draw() {
	const radial = mode.value === "circle";
	if (radial !== wave.classList.contains("radial")) {
		wave.classList.toggle("radial", radial);
		wave.width = radial ? 512 : 720;
		wave.height = radial ? 512 : 150;
	}
	if (wave.dataset.mode !== mode.value) {
		wave.dataset.mode = mode.value;
		wave.setAttribute(
			"aria-label",
			mode.value === "center"
				? "Stereo level history"
				: `${mode.value} frequency spectrum`,
		);
	}
	const { width: w, height: h } = wave;
	const step = w / 42,
		margin = step * 0.14;
	if (!radial && mode.value === "center")
		visualContrast(readings, strength.valueAsNumber, heights);
	const ground = mode.value !== "center";
	ctx.clearRect(0, 0, w, h);
	ctx.fillStyle = color;
	if (radial) {
		ctx.save();
		ctx.translate(256, 256);
		ctx.strokeStyle = color;
		ctx.lineWidth = 4;
		ctx.beginPath();
		ctx.arc(0, 0, 109, 0, 2 * Math.PI);
		ctx.stroke();
		ctx.beginPath();
		for (let i = 0; i < 42; i++) {
			const size =
				9 + 115 * Math.min(1, bands[i] * (0.35 + strength.valueAsNumber / 60));
			ctx.roundRect(-5, -119 - size, 10, size, 5);
			ctx.rotate(Math.PI / 21);
		}
		ctx.fill();
		ctx.restore();
		return;
	}
	ctx.beginPath();
	for (let i = 0; i < 42; i++) {
		const j = (head + i * 2) % 84;
		const l = heights[j];
		const r = heights[j + 1];
		const top = ground
			? (h - 5) *
				(1 - Math.min(1, bands[i] * (0.35 + strength.valueAsNumber / 60)))
			: ((h - 5) * (1 - l)) / 2;
		const bottom = ground ? h : (h + 5) / 2 + (r * (h - 5)) / 2;
		ctx.roundRect(
			step * i + margin,
			mode.value === "ceiling" ? 0 : top,
			step - 2 * margin,
			bottom - top,
			5,
		);
	}
	ctx.fill();
}
function styleWave() {
	color = getComputedStyle(get("live")).color;
	draw();
}
function adjust() {
	get("strengthText").textContent = `${strength.value}%`;
	draw();
}
strength.oninput = adjust;
strength.onchange = () => localStorage.setItem("strength", strength.value);
mode.oninput = () => {
	readings.fill(0);
	bands.fill(0);
	void invoke(mode.value !== "center" ? "meter" : "spectrum", {
		enabled: false,
	}).catch(console.error);
	draw();
};
mode.onchange = () => {
	localStorage.setItem("waveMode", mode.value);
	draw();
};
new MutationObserver(styleWave).observe(root, {
	attributes: true,
	attributeFilter: ["style"],
});
styleWave();
adjust();
async function sample() {
	if (sampling) return;
	sampling = true;
	try {
		const eq = panel === "contour";
		const ground = eq || mode.value !== "center";
		const data = await invoke<number[]>(ground ? "spectrum" : "meter", {
			enabled: true,
		});
		if (eq) {
			if (panel === "contour" && timer !== undefined) analyzer(data);
			return;
		}
		if (ground !== (mode.value !== "center")) return;
		if (timer !== undefined) {
			if (ground) {
				for (let i = 0; i < 42; i++) {
					const target = Math.min(1, Math.log1p(data[i] * 250) / 5);
					bands[i] += (target - bands[i]) * (target > bands[i] ? 0.85 : 0.42);
				}
				draw();
				return;
			}
			readings.set(data, head);
			head = (head + 2) % readings.length;
			draw();
		}
	} catch {
		get("live").textContent = "Unavailable";
	} finally {
		sampling = false;
	}
}
function refreshMeter() {
	const on = active("levels");
	const run =
		on &&
		playing &&
		(panel === "visual" || panel === "contour") &&
		!document.hidden;
	const state = !on ? "Off" : playing ? "Live" : "Idle";
	if (get("live").textContent !== state) get("live").textContent = state;
	if (run && timer === undefined)
		timer = window.setInterval(sample, document.hasFocus() ? 80 : 250);
	if (!run && timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
		invoke("meter", { enabled: false }).catch(console.error);
		invoke("spectrum", { enabled: false }).catch(console.error);
		bands.fill(0);
		analyzer([]);
		readings.fill(0);
		draw();
	}
}
function refocus() {
	if (timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
		refreshMeter();
	}
}
window.addEventListener("focus", refocus);
window.addEventListener("blur", refocus);
document.addEventListener("visibilitychange", refreshMeter);
reduce.onchange = applyEffects;
applyEffects();

const dir = get<HTMLSelectElement>("direction");
dir.value = localStorage.getItem("direction") || "down";
input("fade").checked = localStorage.getItem("fade") === "true";
const overlap = input("overlap");
overlap.value = localStorage.getItem("fadeLength") ?? "1";
function fadeLabel() {
	get("fadeTime").textContent = `${overlap.valueAsNumber.toFixed(1)} s`;
	overlap.disabled = !active("fade");
}
overlap.oninput = fadeLabel;
fadeLabel();
export type Command = {
	overlap?: number;
	kind: string;
	tenths?: number;
	semitones?: number | null;
	id?: number;
	index?: number;
	direction?: string;
	crossfade?: boolean;
	tracks?: number[];
};
let send: (command: Command) => Promise<void>;
let lookup: (id: number) => string;
let previous = "";
export async function connect(control: typeof send, name: typeof lookup) {
	send = control;
	lookup = name;
	const save = async () => {
		await send({
			kind: "settings",
			direction: dir.value,
			crossfade: active("fade"),
			overlap: overlap.valueAsNumber,
		});
		fadeLabel();
		localStorage.setItem("fadeLength", overlap.value);
		localStorage.setItem("direction", dir.value);
		localStorage.setItem("fade", String(active("fade")));
	};
	overlap.onchange = dir.onchange = input("fade").onchange = save;
	get("clearQueue").onclick = () => send({ kind: "clear" });
	get("nextQueued").onclick = () => send({ kind: "next" });
	await save();
}
export function enqueue(id: number) {
	activate("queue");
	return send({ kind: "enqueue", id });
}
export function syncPanel(running: boolean, ids: number[]) {
	playing = running;
	refreshMeter();
	const key = JSON.stringify(ids.map((id) => [id, lookup(id)]));
	if (previous === key) return;
	previous = key;
	get("queueSize").textContent = String(ids.length);
	get<HTMLButtonElement>("clearQueue").disabled = !ids.length;
	get<HTMLButtonElement>("nextQueued").disabled = !ids.length;
	const list = get("pending");
	list.textContent = ids.length ? "" : "Use + on a song to queue it.";
	ids.forEach((id, index) => {
		const row = document.createElement("div");
		const title = document.createElement("b");
		title.textContent = `${index + 1}. ${lookup(id)}`;
		const remove = document.createElement("button");
		remove.textContent = "×";
		remove.title = "Remove from queue";
		remove.setAttribute("aria-label", `Remove ${lookup(id)} from queue`);
		remove.onclick = () => send({ kind: "remove", index });
		row.append(title, remove);
		list.append(row);
	});
}

const pitch = input("pitch"),
	linked = input("linked");
const resetPitch = get<HTMLButtonElement>("resetPitch");
function updatePitch() {
	pitch.disabled = resetPitch.disabled = linked.checked;
	const value = pitch.valueAsNumber;
	get("pitchText").textContent = linked.checked
		? "Linked"
		: `${value > 0 ? "+" : ""}${value} st`;
	pitch.setAttribute("aria-valuetext", `${value} semitones`);
	void send({ kind: "pitch", semitones: linked.checked ? null : value });
}
linked.onchange = pitch.oninput = updatePitch;
resetPitch.onclick = () => {
	pitch.value = "0";
	updatePitch();
};
const rate = input("rate");
let queuedRate = 10;
let sendingRate = false;
async function updateRate() {
	queuedRate = Math.round(rate.valueAsNumber * 10);
	get("rateText").textContent = `${(queuedRate / 10).toFixed(1)}×`;
	rate.setAttribute("aria-valuetext", get("rateText").textContent ?? "");
	if (sendingRate) return;
	sendingRate = true;
	try {
		let sent: number;
		do {
			sent = queuedRate;
			await send({ kind: "speed", tenths: sent });
		} while (sent !== queuedRate);
	} finally {
		sendingRate = false;
	}
}
rate.value = "1";
rate.oninput = updateRate;
get("normalRate").onclick = () => {
	rate.value = "1";
	updateRate();
};
get("slower").onclick = () => {
	rate.stepDown();
	updateRate();
};
get("faster").onclick = () => {
	rate.stepUp();
	updateRate();
};
