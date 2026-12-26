import { retime } from "./retime.js";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const { invoke } = window.__TAURI__.core;
const image = get<HTMLImageElement>("clipView"),
	poster = get<HTMLCanvasElement>("clipPoster");
const note = get("clipNote"),
	empty = get("clipEmpty"),
	pick = get<HTMLButtonElement>("pickClip"),
	remove = get<HTMLButtonElement>("clearClip"),
	pause = get<HTMLButtonElement>("pauseClip");
let url = "",
	open = false,
	loaded = false,
	busy = false,
	paused = false;
function refresh() {
	buttons();
	const animate =
		open &&
		!document.hidden &&
		!paused &&
		get<HTMLInputElement>("motion").checked;
	if (animate && url) {
		if (image.src !== url) image.src = url;
	} else if (image.hasAttribute("src")) {
		if (image.complete && image.naturalWidth)
			poster.getContext("2d")?.drawImage(image, 0, 0);
		image.removeAttribute("src");
	}
	image.hidden = !animate || !url;
	poster.hidden = animate || !url;
	empty.hidden = !!url;
	remove.disabled = busy || !url;
	pick.disabled = busy;
	pause.disabled = !url || !get<HTMLInputElement>("motion").checked;
	pause.textContent = paused ? "Play" : "Pause";
	pick.textContent = url ? "Replace" : "Choose file";
}
function release() {
	if (url) URL.revokeObjectURL(url);
	url = "";
	source = undefined;
	blob = undefined;
	poster.width = poster.height = 1;
}
export async function display(data: Uint8Array, save: boolean) {
	const oldBlob = blob;
	const next = gifURL(data);
	try {
		const test = new Image();
		test.src = next;
		await test.decode();
		if (save) await invoke("store_clip", data);
		const newBlob = blob;
		release();
		url = next;
		source = data;
		blob = newBlob;
		get("loops").style.setProperty(
			"--ratio",
			String(test.naturalWidth / test.naturalHeight),
		);
		poster.width = test.naturalWidth;
		poster.height = test.naturalHeight;
		poster.getContext("2d")?.drawImage(test, 0, 0);
		paused = false;
		note.textContent = `${poster.width} × ${poster.height} · ${(data.byteLength / 1048576).toFixed(2)} MB · On device`;
	} catch (error) {
		blob = oldBlob;
		URL.revokeObjectURL(next);
		throw error;
	}
}
function waitVideo(video: HTMLVideoElement, event: string) {
	return new Promise<void>((resolve, reject) => {
		const clean = () => {
			clearTimeout(timer);
			video.removeEventListener(event, ok);
			video.removeEventListener("error", fail);
		};
		const ok = () => {
			clean();
			resolve();
		};
		const fail = () => {
			clean();
			reject(
				Error(
					`Cannot decode clip at ${event} (${video.error?.message ?? "timeout"}, ${video.duration}s). Try H.264 MP4 or WebM.`,
				),
			);
		};
		const timer = window.setTimeout(fail, 6000);
		video.addEventListener(event, ok);
		video.addEventListener("error", fail);
	});
}
async function snapshot(video: HTMLVideoElement) {
	const end = performance.now() + 4000;
	while (performance.now() < end) {
		if (video.error) throw Error(video.error.message);
		if (
			!video.seeking &&
			video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
		) {
			try {
				return await createImageBitmap(video);
			} catch (error) {
				if (
					!(error instanceof DOMException && error.name === "InvalidStateError")
				)
					throw error;
			}
		}
		await new Promise((resolve) => setTimeout(resolve, 16));
	}
	throw Error("Video frame unavailable. Try a different video codec.");
}
export async function convertVideo(
	blob: Blob,
	progress: (percent: number) => void,
) {
	const video = document.createElement("video");
	video.muted = true;
	video.preload = "auto";
	const src = URL.createObjectURL(blob);
	let worker: Worker | undefined;
	const deadline = performance.now() + 240000;
	try {
		const metadata = waitVideo(video, "loadedmetadata");
		video.src = src;
		await metadata;
		const w = video.videoWidth,
			h = video.videoHeight;
		if (!w || !h || Math.max(w, h) > 1920 || w * h > 1920 * 1080)
			throw Error("Choose a video up to 1080p.");
		if (video.duration === Infinity) {
			const change = Promise.all([
				waitVideo(video, "durationchange"),
				waitVideo(video, "seeked"),
			]);
			video.currentTime = 1e8;
			await change;
		}
		const duration = video.duration;
		if (!(duration > 0 && duration <= 50))
			throw Error("Choose a video up to 50 seconds.");
		const scale = Math.min(1, 360 / Math.max(w, h));
		const canvas = document.createElement("canvas");
		const width = Math.max(1, Math.round(w * scale)),
			height = Math.max(1, Math.round(h * scale));
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext("2d", {
			willReadFrequently: true,
		}) as CanvasRenderingContext2D;
		ctx.imageSmoothingQuality = "high";
		const frames = Math.max(1, Math.round(duration * 10)),
			delay = Math.max(2, Math.round((duration * 100) / frames));
		const encoder = new Worker(new URL("./gif-worker.js", import.meta.url), {
			type: "module",
		});
		worker = encoder;
		for (let i = 0; i < frames; i++) {
			if (performance.now() > deadline)
				throw Error("Conversion took too long. Choose a smaller clip.");
			const ready = waitVideo(video, "seeked");
			video.currentTime = ((i + 0.25) * duration) / frames;
			await ready;
			// Snapshot a decoded frame after the seek. A hardware-backed video
			// surface can still be pending when a synchronous draw is requested.
			const frame = await snapshot(video);
			try {
				ctx.drawImage(frame, 0, 0, width, height);
			} finally {
				frame.close();
			}
			const pixels = ctx.getImageData(0, 0, width, height).data;
			const bytes = await new Promise<Uint8Array | undefined>(
				(resolve, reject) => {
					const timer = window.setTimeout(
						() => reject(Error("GIF encoding timed out.")),
						6000,
					);
					encoder.onmessage = (e) => {
						clearTimeout(timer);
						if (e.data.error) reject(Error(e.data.error));
						else resolve(e.data.bytes);
					};
					encoder.onerror = () => {
						clearTimeout(timer);
						reject(Error("Could not start GIF encoder."));
					};
					encoder.postMessage(
						{ width, height, delay, pixels, done: i === frames - 1 },
						[pixels.buffer],
					);
				},
			);
			progress(Math.round((100 * (i + 1)) / frames));
			if (bytes) return bytes;
		}
		throw Error("No frames decoded.");
	} finally {
		worker?.terminate();
		video.removeAttribute("src");
		video.load();
		URL.revokeObjectURL(src);
	}
}
async function run(task: () => Promise<void>) {
	if (busy) {
		note.textContent = "A clip is already being processed.";
		return;
	}
	busy = true;
	refresh();
	try {
		await task();
	} catch (e) {
		note.textContent = String(e);
	} finally {
		busy = false;
		refresh();
	}
}
let loading: Promise<void> | undefined;
export function showClip(active: boolean, preview = false) {
	open = active;
	refresh();
	if (active && !preview && !loaded && !busy) {
		loaded = true;
		loading = run(async () => {
			await library();
			await loadSelected();
		});
	}
}
export async function importClip(path: string | null) {
	await loading;
	await run(async () => {
		const raw = await invoke<ArrayBuffer>("pick_clip", { path });
		if (!raw.byteLength) return;
		const data = new Uint8Array(raw);
		const gif =
			data[0] === 71
				? data
				: await convertVideo(
						new Blob([raw], {
							type: data[0] === 26 ? "video/webm" : "video/mp4",
						}),
						(p) => {
							note.textContent = `Converting locally · ${p}%`;
						},
					);
		await display(gif, true);
		await library();
		loaded = true;
	});
	if (!loaded && open) showClip(true);
}
pick.onclick = () => importClip(null);
pause.onclick = () => {
	paused = !paused;
	refresh();
};
remove.onclick = () =>
	void run(async () => {
		await invoke("store_clip", new Uint8Array(0));
		release();
		await library();
		note.textContent = "Display cleared. Saved GIFs are still in Gallery.";
	});
document.addEventListener("visibilitychange", refresh);
get("motion").addEventListener("change", refresh);

const bank = get<HTMLSelectElement>("savedClips"),
	nameField = get<HTMLInputElement>("clipName"),
	speed = get<HTMLInputElement>("clipSpeed");
const saveButton = get<HTMLButtonElement>("saveClip"),
	deleteButton = get<HTMLButtonElement>("deleteClip");
let source: Uint8Array | undefined;
let confirming = false;
type Gallery = [[number, string][], number | null];
function buttons() {
	bank.disabled = busy || bank.options.length < 2;
	deleteButton.disabled = busy || !bank.value;
	saveButton.disabled = busy || !url;
	speed.disabled = busy || !url;
	get<HTMLButtonElement>("hideGallery").disabled = !url;
}
function resetConfirm() {
	confirming = false;
	deleteButton.textContent = "Delete";
}
async function library(action = "list") {
	const [entries, selected] = await invoke<Gallery>("gallery", {
		action,
		id: bank.value ? Number(bank.value) : null,
		name: nameField.value.trim(),
	});
	bank.replaceChildren(
		new Option("Saved GIFs…", ""),
		...entries.map(([id, n]) => new Option(n, String(id))),
	);
	bank.value = selected ? String(selected) : "";
	nameField.value = selected ? bank.selectedOptions[0].text : "";
	resetConfirm();
	buttons();
}
async function loadSelected() {
	const data = await invoke<ArrayBuffer>("load_clip");
	if (data.byteLength) await display(new Uint8Array(data), false);
	else {
		release();
		note.textContent = "Choose a GIF or short video.";
	}
}
saveButton.onclick = () =>
	void run(async () => {
		await library("save");
		note.textContent = "Saved to Gallery.";
	});
bank.onchange = () =>
	void run(async () => {
		if (!bank.value) {
			await library();
			return;
		}
		await library("choose");
		await loadSelected();
	});
deleteButton.onclick = () => {
	if (!confirming) {
		confirming = true;
		deleteButton.textContent = "Confirm delete";
		return;
	}
	void run(async () => {
		await library("delete");
		await loadSelected();
	});
};
function speedText() {
	get("clipRate").textContent = `${speed.valueAsNumber.toFixed(2)}×`;
}
speed.value = localStorage.getItem("clipSpeed") ?? "1";
speedText();
speed.oninput = speedText;
speed.onchange = () => {
	localStorage.setItem("clipSpeed", speed.value);
	if (!source) return;
	const next = gifURL(source);
	URL.revokeObjectURL(url);
	url = next;
	refresh();
};
get("normalClip").onclick = () => {
	speed.value = "1";
	speedText();
	speed.dispatchEvent(new Event("change"));
};
const beatGif = get<HTMLInputElement>("beatGif");
beatGif.checked = localStorage.getItem("beatGif") === "true";
let blob: Blob | undefined,
	beatTimer: number | undefined,
	lastBeat: number | undefined;
export function galleryClock(
	seconds: number,
	playing: boolean,
	{ bpm, offset }: { bpm: number; offset: number },
) {
	clearTimeout(beatTimer);
	const enabled = () =>
		beatGif.checked && open && !image.hidden && !!url && !document.hidden;
	if (!enabled()) {
		lastBeat = undefined;
		return;
	}
	const label = bpm ? `${bpm} BPM` : "Set BPM in Tempo";
	if (get("beatLabel").textContent !== label)
		get("beatLabel").textContent = label;
	if (!playing || !bpm) {
		lastBeat = undefined;
		return;
	}
	const beat = ((seconds - offset) * bpm) / 60;
	function fire(index: number) {
		if (!enabled() || !blob) return;
		if (lastBeat !== undefined && lastBeat !== index) {
			const prev = url;
			url = URL.createObjectURL(blob);
			image.src = url;
			URL.revokeObjectURL(prev);
		}
		lastBeat = index;
	}
	const index = Math.floor(beat);
	if (lastBeat === undefined || index > lastBeat || index < lastBeat - 1)
		fire(index);
	const ms = 60000 / bpm / get<HTMLInputElement>("rate").valueAsNumber;
	function next(i: number) {
		if (!enabled()) return;
		fire(i);
		beatTimer = window.setTimeout(() => next(i + 1), ms);
	}
	beatTimer = window.setTimeout(() => next(index + 1), (index + 1 - beat) * ms);
}
function gifURL(data: Uint8Array) {
	blob = new Blob(
		[retime(data, speed.valueAsNumber) as Uint8Array<ArrayBuffer>],
		{ type: "image/gif" },
	);
	return URL.createObjectURL(blob);
}
