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
	poster.width = poster.height = 1;
}
async function display(data: Uint8Array, save: boolean) {
	const next = URL.createObjectURL(
		new Blob([data as Uint8Array<ArrayBuffer>], { type: "image/gif" }),
	);
	try {
		const test = new Image();
		test.src = next;
		await test.decode();
		if (save) await invoke("store_clip", data);
		release();
		url = next;
		poster.width = test.naturalWidth;
		poster.height = test.naturalHeight;
		poster.getContext("2d")?.drawImage(test, 0, 0);
		paused = false;
		note.textContent = `${poster.width} × ${poster.height} · ${(data.byteLength / 1048576).toFixed(2)} MB · Saved locally`;
	} catch (error) {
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
export async function convertVideo(
	blob: Blob,
	progress: (percent: number) => void,
) {
	const video = document.createElement("video");
	video.muted = true;
	video.preload = "auto";
	const src = URL.createObjectURL(blob);
	let worker: Worker | undefined;
	const deadline = performance.now() + 90000;
	try {
		const metadata = waitVideo(video, "loadedmetadata");
		video.src = src;
		await metadata;
		const w = video.videoWidth,
			h = video.videoHeight;
		if (!w || !h || Math.max(w, h) > 1920 || w * h > 1920 * 1080)
			throw Error("Choose a video up to 1080p.");
		if (video.duration === Infinity) {
			const change = waitVideo(video, "durationchange");
			video.currentTime = 1e8;
			await change;
		}
		const duration = video.duration;
		if (!(duration > 0 && duration <= 15))
			throw Error("Choose a video up to 15 seconds.");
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
			ctx.drawImage(video, 0, 0, width, height);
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
			const data = await invoke<ArrayBuffer>("load_clip");
			if (data.byteLength) await display(new Uint8Array(data), false);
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
		note.textContent = "Removed from Vyra75.";
	});
document.addEventListener("visibilitychange", refresh);
get("motion").addEventListener("change", refresh);
