const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const dialog = get<HTMLDialogElement>("arranger"),
	canvas = get<HTMLCanvasElement>("timeline"),
	ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
const zoom = input("arrZoom"),
	scroll = input("arrScroll"),
	from = input("fromTime"),
	to = input("toTime"),
	count = input("passes"),
	info = get("arrNote");
const { invoke } = window.__TAURI__.core;
type Region = [number, number, number];
const stamp = (ms: number) =>
	`${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, "0")}`;
function parse(s: string) {
	const parts = s.trim().replace(",", ".").split(":");
	if (!/^([0-9]+:)?[0-9]+(\.[0-9]{1,3})?$/.test(s.trim().replace(",", ".")))
		return NaN;
	const seconds = Number(parts.pop());
	if (parts.length && seconds >= 60) return NaN;
	return Math.round(1000 * (seconds + Number(parts[0] ?? 0) * 60));
}
let track = 0,
	total = 0,
	a = 0,
	b = 0,
	active = -1,
	ticket = 0,
	selection = 0;
let ranges: Region[] = [],
	undo: Region[][] = [],
	peaks: number[] = [];
let saved: (duration: number) => Promise<void>;
function duration() {
	return ranges.reduce((t, [l, r, n]) => t + (r - l) * (n - 1), total);
}
function windowRange() {
	const width = total / zoom.valueAsNumber;
	const left = ((total - width) * scroll.valueAsNumber) / 1000;
	return { width, left };
}
function draw() {
	const { width, left } = windowRange();
	const x = (t: number) => (1200 * (t - left)) / width;
	get("leftTime").textContent = stamp(Math.round(left));
	get("rightTime").textContent = stamp(Math.round(left + width));
	ctx.clearRect(0, 0, 1200, 210);
	ctx.fillStyle = "#a5adc8";
	for (let i = 0; i < 1200; i += 3) {
		const index = Math.min(
			peaks.length - 1,
			Math.floor(((left + (i * width) / 1200) * peaks.length) / total),
		);
		const h = Math.max(2, Math.sqrt(peaks[index] ?? 0) * 93);
		ctx.fillRect(i, 105 - h, 2, h * 2);
	}
	for (const [l, r, n] of ranges) {
		ctx.fillStyle = n ? "#34deb362" : "#ff566a70";
		ctx.fillRect(x(l), 0, x(r) - x(l), 210);
	}
	ctx.fillStyle = "#b48bff48";
	ctx.fillRect(x(a), 0, x(b) - x(a), 210);
	if (playhead >= 0) {
		ctx.fillStyle = "#ffda63";
		ctx.fillRect(x(playhead) - 2, 0, 4, 210);
	}
	ctx.fillStyle = "white";
	for (const t of [a, b]) {
		ctx.fillRect(x(t) - 2, 0, 4, 210);
		ctx.fillRect(x(t) - 6, 83, 12, 44);
	}
}
function bounds() {
	from.value = stamp(a);
	to.value = stamp(b);
	draw();
}
function center() {
	const width = total / zoom.valueAsNumber;
	scroll.hidden = zoom.valueAsNumber === 1;
	scroll.value = String(
		scroll.hidden ? 0 : (1000 * ((a + b) / 2 - width / 2)) / (total - width),
	);
	draw();
}
zoom.oninput = center;
scroll.oninput = draw;
function commitFields() {
	const l = parse(from.value),
		r = parse(to.value);
	if (!(l >= 0 && r <= total && r - l >= 50)) {
		info.textContent =
			"Use times within the song, at least 0.05 seconds apart.";
		return false;
	}
	a = l;
	b = r;
	bounds();
	return true;
}
from.onchange = to.onchange = () => {
	if (commitFields()) center();
};
const timeAt = (e: PointerEvent) => {
	const rect = canvas.getBoundingClientRect(),
		{ left, width } = windowRange();
	return Math.round(
		left +
			width * Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
	);
};
let panStart: { x: number; left: number; id: number } | undefined;
canvas.onwheel = (e) => {
	e.preventDefault();
	if (panStart || !e.deltaY) return;
	const rect = canvas.getBoundingClientRect();
	const anchor = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
	const { left, width } = windowRange();
	const factor = Math.exp(
		-Math.max(-0.45, Math.min(0.45, e.deltaY * (e.deltaMode ? 0.08 : 0.002))),
	);
	zoom.value = String(zoom.valueAsNumber * factor);
	const next = total / zoom.valueAsNumber;
	scroll.hidden = zoom.valueAsNumber === 1;
	scroll.value = String(
		scroll.hidden
			? 0
			: (1000 * (left + anchor * (width - next))) / (total - next),
	);
	draw();
};
canvas.onauxclick = (e) => {
	if (e.button === 1) e.preventDefault();
};
canvas.onlostpointercapture =
	canvas.onpointercancel =
	canvas.onpointerup =
		() => {
			panStart = undefined;
			canvas.style.cursor = "";
		};
canvas.onpointerdown = (e) => {
	if (e.button === 1) {
		e.preventDefault();
		panStart = { x: e.clientX, left: windowRange().left, id: e.pointerId };
		canvas.setPointerCapture(e.pointerId);
		canvas.style.cursor = "grabbing";
		return;
	}
	if (e.button !== 0 || panStart) return;
	const t = timeAt(e),
		tol = (windowRange().width * 12) / canvas.clientWidth;
	selection = Math.abs(t - a) <= tol ? b : Math.abs(t - b) <= tol ? a : t;
	canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
	if (!canvas.hasPointerCapture(e.pointerId)) return;
	if (panStart) {
		const { width } = windowRange();
		if (e.pointerId === panStart.id && width < total) {
			scroll.value = String(
				(1000 *
					(panStart.left -
						((e.clientX - panStart.x) * width) / canvas.clientWidth)) /
					(total - width),
			);
			draw();
		}
		return;
	}
	const t = timeAt(e);
	if (Math.abs(t - selection) < 50) return;
	a = Math.min(selection, t);
	b = Math.max(selection, t);
	bounds();
};
function render() {
	get("arrDuration").textContent = `${stamp(total)} → ${stamp(duration())}`;
	const list = get("regions");
	list.textContent = ranges.length
		? ""
		: "No edits. Choose a section to cut or repeat.";
	get<HTMLButtonElement>("undoRange").disabled = !undo.length;
	get("cut").textContent = active < 0 ? "Cut selection" : "Update as cut";
	get("repeatPart").textContent = active < 0 ? "Loop selection" : "Update loop";
	ranges.forEach(([l, r, n], i) => {
		const row = document.createElement("div"),
			pick = document.createElement("button"),
			remove = document.createElement("button");
		pick.textContent = `${n ? `Loop · ${n} plays` : "Cut"}   ${stamp(l)} – ${stamp(r)}`;
		pick.className = n ? "loopRange" : "cutRange";
		pick.setAttribute("aria-pressed", String(i === active));
		pick.onclick = () => {
			active = i;
			a = l;
			b = r;
			if (n) count.value = String(n);
			center();
			render();
			info.textContent = "Adjust the selection and press Update.";
		};
		remove.textContent = "Remove";
		remove.onclick = () => {
			change(ranges.filter((_, k) => k !== i));
		};
		row.append(pick, remove);
		list.append(row);
	});
	bounds();
}
function change(next: Region[]) {
	undo.push(ranges);
	if (undo.length > 60) undo.shift();
	ranges = next;
	active = -1;
	render();
	info.textContent = "Unsaved edits";
}
function apply(n: number) {
	if (!commitFields()) return;
	if (!Number.isInteger(n) || n < 0 || n === 1 || n > 99) {
		info.textContent = "Set 2 to 99 total plays.";
		return;
	}
	const next = ranges.filter((_, i) => i !== active);
	if (next.some(([l, r]) => a < r && b > l)) {
		info.textContent = "Ranges overlap. Select an existing row to change it.";
		return;
	}
	next.push([a, b, n]);
	change(next.sort((l, r) => l[0] - r[0]));
}
get("cut").onclick = () => apply(0);
get("repeatPart").onclick = () => {
	if (!count.checkValidity() || !count.value) {
		info.textContent = "Set 2 to 99 total plays.";
		return;
	}
	apply(count.valueAsNumber);
};
get("newRange").onclick = () => {
	active = -1;
	a = Math.min(b, total - 50);
	b = Math.min(total, a + 5000);
	center();
	render();
	info.textContent = "Drag to select another region.";
};
get("undoRange").onclick = () => {
	ranges = undo.pop() ?? ranges;
	active = -1;
	render();
	info.textContent = "Undone";
};
get("restoreRange").onclick = () => change([]);
let timer: number | undefined,
	playhead = -1,
	previewNumber = 0;
function originalTime(position: number, edits: Region[]) {
	let cursor = 0;
	for (const [l, r, n] of edits) {
		if (position < l - cursor) return cursor + position;
		position -= l - cursor;
		if (position < (r - l) * n) return l + (position % (r - l));
		position -= (r - l) * n;
		cursor = r;
	}
	return cursor + position;
}
async function preview(
	id: number | null,
	regions: Region[],
	start: number,
	end: number,
) {
	const request = ++previewNumber;
	clearInterval(timer);
	playhead = -1;
	draw();
	await invoke("audition", { id, regions, start, end });
	if (id && request === previewNumber) {
		const began = performance.now();
		timer = window.setInterval(() => {
			const now = start + performance.now() - began;
			if (now >= end) {
				clearInterval(timer);
				playhead = -1;
				info.textContent = "Preview finished";
			} else {
				playhead = originalTime(now, regions);
			}
			draw();
		}, 50);
	}
}
function stop() {
	return preview(null, [], 0, 0);
}
function report(e: unknown) {
	info.textContent = String(e);
}
get("listenRange").onclick = () => {
	if (commitFields()) {
		info.textContent = "Playing original selection";
		void preview(track, [], a, b).catch(report);
	}
};
get("listenJoin").onclick = () => {
	if (!commitFields()) return;
	let at = a;
	for (const [l, r, n] of ranges) {
		if (l >= a) break;
		if (r <= a) at += (r - l) * (n - 1);
		else if (!n) at -= a - l;
	}
	const start = Math.max(0, at - 1750);
	info.textContent = "Previewing the transition";
	void preview(
		track,
		ranges,
		start,
		Math.min(duration(), at + Math.max(5000, Math.min(20000, (b - a) * 2))),
	).catch(report);
};
get("listenEdit").onclick = () => {
	info.textContent = "Playing saved and pending edits";
	void preview(track, ranges, 0, duration()).catch(report);
};
get("stopRange").onclick = () => {
	void stop().catch(report);
	info.textContent = "Stopped";
};
let initial = "";
function closeEditor() {
	if (
		JSON.stringify(ranges) !== initial &&
		info.textContent !== "Close again to discard unsaved edits."
	) {
		void stop().catch(report);
		info.textContent = "Close again to discard unsaved edits.";
		return;
	}
	dialog.close();
}
get("cancelCuts").onclick = closeEditor;
dialog.oncancel = (e) => {
	e.preventDefault();
	closeEditor();
};
dialog.onclose = () => {
	ticket++;
	void stop().catch(console.error);
};
get("saveRanges").onclick = async () => {
	if (
		active >= 0 &&
		(ranges[active][0] !== a ||
			ranges[active][1] !== b ||
			(ranges[active][2] > 0 && ranges[active][2] !== count.valueAsNumber))
	) {
		info.textContent = "Update the selected edit before saving.";
		return;
	}
	const button = get<HTMLButtonElement>("saveRanges");
	button.disabled = true;
	try {
		await stop();
		const seconds = await invoke<number>("save_ranges", {
			id: track,
			regions: ranges,
		});
		await saved(seconds);
		dialog.close();
	} catch (e) {
		report(e);
	} finally {
		button.disabled = false;
	}
};
export async function arrange(id: number, title: string, onSave: typeof saved) {
	const token = ++ticket;
	[total, ranges] = await invoke<[number, Region[]]>("edit_ranges", { id });
	initial = JSON.stringify(ranges);
	track = id;
	saved = onSave;
	peaks = [];
	undo = [];
	active = -1;
	zoom.value = "1";
	scroll.hidden = true;
	scroll.value = "0";
	a = 0;
	b = Math.min(total, 5000);
	count.value = "2";
	get("arrSong").textContent = title;
	info.textContent =
		"Plays includes the first pass. Add a cut or loop before saving.";
	dialog.showModal();
	render();
	invoke<number[]>("waveform", { id })
		.then((v) => {
			if (token === ticket) {
				peaks = v;
				draw();
			}
		})
		.catch((e) => {
			if (token === ticket) report(e);
		});
}
