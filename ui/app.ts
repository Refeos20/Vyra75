import "./theme.js";
import "./stars.js";
import { arrange } from "./arrange.js";
import { bannerPicker, bindBanner } from "./banners.js";
import { galleryClock } from "./clip.js";
import { chooseCover, dropCover } from "./crop.js";
import { grip } from "./drag.js";
import { displayArt, spinArt } from "./focus.js";
import { setupInfo } from "./info.js";
import { progress } from "./lab.js";
import { lyricsPosition, lyricsTrack } from "./lyrics.js";
import { time } from "./main.js";
import {
	type Command,
	connect,
	dragTarget,
	dropClip,
	enqueue,
	syncPanel,
} from "./panels.js";
import {
	filterSongs,
	include,
	register,
	restore,
	scope,
	unregister,
	visibleIds,
} from "./playlists.js";
import { studio } from "./studio.js";
import { beatInfo, tempoTrack, updateBpm } from "./tempo.js";

type Tags = {
	bpm: number | null;
	title: string;
	artist: string;
	genre: string;
	year: string;
};
type Track = {
	id: number;
	tags: Tags;
	duration: number;
	cover: boolean;
	mix: [number, number] | null;
	banner: boolean;
};
type Status = {
	pending?: number[];
	playing: boolean;
	position: number;
	mode?: Mode;
	id?: number;
	failure?: string;
};
window.addEventListener("contextmenu", (event) => event.preventDefault(), {
	capture: true,
});
const library = new Map<number, Track>();
declare global {
	interface Window {
		__TAURI__: {
			core: {
				invoke<T>(
					cmd: string,
					args?: Record<string, unknown> | Uint8Array,
				): Promise<T>;
			};
			webview: {
				getCurrentWebview(): {
					onDragDropEvent(
						cb: (e: {
							payload: {
								type: string;
								paths: string[];
								position?: { x: number; y: number };
							};
						}) => void,
					): Promise<unknown>;
				};
			};
		};
	}
}
const {
	core: { invoke },
	webview,
} = window.__TAURI__;
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const list = get("list"),
	play = get<HTMLButtonElement>("play"),
	seek = input("seek"),
	editor = get<HTMLDialogElement>("editor"),
	form = get<HTMLFormElement>("tags");
let selected: Track | undefined,
	editing: Track | undefined,
	count = 0,
	playing = false,
	seeking = false,
	busy = false;
let dismiss: number | undefined;
function note(error: unknown) {
	clearTimeout(dismiss);
	const notice = get("notice");
	notice.textContent = String(error);
	if (notice.textContent)
		dismiss = window.setTimeout(() => {
			notice.textContent = "";
		}, 10000);
}
function el(tag: string, cls: string, text = "") {
	const element = document.createElement(tag);
	element.className = cls;
	element.textContent = text;
	return element;
}
const observer = new IntersectionObserver((entries) => {
	for (const entry of entries) {
		const node = entry.target as HTMLElement;
		node.dataset.visible = String(entry.isIntersecting);
		if (!entry.isIntersecting) {
			node.textContent = "?";
			continue;
		}
		invoke<ArrayBuffer>("artwork", { id: Number(node.dataset.id) })
			.then((data) => {
				if (
					!node.isConnected ||
					!node.getClientRects().length ||
					node.dataset.visible !== "true"
				)
					return;
				const img = new Image();
				img.alt = "";
				const url = URL.createObjectURL(
					new Blob([data], { type: "image/jpeg" }),
				);
				img.onload = () => URL.revokeObjectURL(url);
				img.onerror = () => {
					URL.revokeObjectURL(url);
					node.textContent = "?";
				};
				img.src = url;
				node.replaceChildren(img);
			})
			.catch(note);
	}
});
const tileMenu = get("tileMenu");
let menuRow: HTMLElement | null = null;
list.oncontextmenu = (event) => {
	const row = (event.target as Element).closest<HTMLElement>(".row");
	if (!row || !list.classList.contains("tiles")) return;
	menuRow = row;
	tileMenu.showPopover();
	const rect = row.getBoundingClientRect();
	const x = event.clientX || rect.left + 8,
		y = event.clientY || rect.top + 8;
	tileMenu.style.left = `${Math.max(6, Math.min(x, innerWidth - tileMenu.offsetWidth - 6))}px`;
	tileMenu.style.top = `${Math.max(6, Math.min(y, innerHeight - tileMenu.offsetHeight - 6))}px`;
	tileMenu.querySelector("button")?.focus({ preventScroll: true });
};
tileMenu.onclick = (e) => {
	const action = (e.target as HTMLElement).closest("button")?.dataset.action;
	if (!action) return;
	tileMenu.hidePopover();
	menuRow?.querySelector<HTMLButtonElement>(`.${action}`)?.click();
};
const dismissTileMenu = () => {
	if (tileMenu.matches(":popover-open")) tileMenu.hidePopover();
};
list.addEventListener("scroll", dismissTileMenu);
window.addEventListener("resize", dismissTileMenu);
get("openAbout").onclick = () => get<HTMLDialogElement>("about").showModal();
const shelf = get("shelf");
function layout(grid: boolean) {
	list.classList.toggle("tiles", grid);
	shelf.setAttribute("aria-pressed", String(grid));
	shelf.title = grid ? "Show song list" : "Show cover grid";
}
layout(localStorage.getItem("tiles") === "true");
shelf.onclick = () => {
	layout(!list.classList.contains("tiles"));
	localStorage.setItem("tiles", String(list.classList.contains("tiles")));
};
const lightbox = get<HTMLDialogElement>("lightbox"),
	large = get<HTMLImageElement>("largeArt");
lightbox.onclick = () => lightbox.close();
lightbox.onclose = () => {
	URL.revokeObjectURL(large.src);
	large.removeAttribute("src");
};
function song(node: HTMLElement, t: Track) {
	const old = node.querySelector(".cover");
	if (old) observer.unobserve(old);
	const cover = el("span", "cover", "?");
	if (t.cover) {
		cover.dataset.id = String(t.id);
		observer.observe(cover);
	}
	const copy = el("span", "copy");
	copy.append(
		el("b", "", t.tags.title),
		el("span", "info", t.tags.artist || "Unknown artist"),
	);
	node.replaceChildren(cover, copy);
	node.setAttribute("aria-label", t.tags.title);
	if (node.id === "current") {
		if (t.cover) {
			cover.classList.add("zoomable");
			cover.title = "View cover";
			cover.onclick = async () => {
				try {
					const bytes = await invoke<ArrayBuffer>("artwork", { id: t.id });
					if (!cover.isConnected || lightbox.open) return;
					large.src = URL.createObjectURL(new Blob([bytes]));
					lightbox.showModal();
				} catch (e) {
					note(e);
				}
			};
		}
		for (const label of copy.querySelectorAll<HTMLElement>("b,.info")) {
			const text = el("span", "ticker", label.textContent ?? "");
			label.replaceChildren(text);
			label.onmouseenter = () => {
				const excess = text.offsetWidth - label.clientWidth;
				if (excess > 1)
					text.animate(
						[
							{ transform: "translateX(0)" },
							{ transform: `translateX(-${excess}px)` },
						],
						{
							duration: Math.max(1500, excess * 42),
							direction: "alternate",
							iterations: Infinity,
							delay: 250,
						},
					);
			};
			label.onmouseleave = () => {
				for (const a of text.getAnimations()) a.cancel();
			};
		}
	} else {
		cover.title = "Play now";
		copy.title = [t.tags.title, t.tags.artist].filter(Boolean).join(" · ");
	}
}
function render(t: Track) {
	const row = get(`row${t.id}`);
	song(row.children[0] as HTMLElement, t);
	row.children[1].textContent = [t.tags.genre, t.tags.year]
		.filter(Boolean)
		.join(" · ");
	if (t === selected) {
		song(get("current"), t);
		displayArt(t.id, t.cover);
	}
}
async function control(command: Command) {
	const n = ++serial;
	try {
		const result = await invoke<Status>("control", { command });
		if (n === serial) update(result);
	} catch (err) {
		note(err);
	}
}
let playingScope = -1;
let deleting: Track | undefined;
const deletion = get<HTMLDialogElement>("deleteDialog");
get("keep").onclick = () => deletion.close();
get("confirmDelete").onclick = async () => {
	const track = deleting;
	if (!track) return;
	const confirm = get<HTMLButtonElement>("confirmDelete");
	confirm.disabled = true;
	try {
		const state = await invoke<Status>("delete_track", { id: track.id });
		++serial;
		const row = get(`row${track.id}`);
		const art = row.querySelector(".cover");
		if (art) observer.unobserve(art);
		row.remove();
		library.delete(track.id);
		unregister(track.id);
		count--;
		get("empty").hidden = count > 0 || scope() !== 0;
		if (track === selected) {
			selected = undefined;
			displayArt();
			displayMix();
			const current = get("current");
			const cover = current.querySelector(".cover");
			if (cover) observer.unobserve(cover);
			current.replaceChildren(
				el("div", "cover", "?"),
				el("b", "", "No track selected"),
			);
			play.disabled = true;
			seek.disabled = true;
			get("total").textContent = "0:00";
		}
		update(state);
		deletion.close();
	} catch (err) {
		get("deleteError").textContent = String(err);
	} finally {
		confirm.disabled = false;
	}
};
function rowActions(t: Track, row: HTMLElement) {
	row.dataset.id = String(t.id);
	const drag = grip(
		t.id,
		row,
		(key, tracks) => {
			if (playingScope === key) control({ kind: "order", tracks });
		},
		note,
	);
	const plus = el("button", "addQueue", "+");
	plus.title = "Add to queue";
	plus.setAttribute("aria-label", `Queue ${t.tags.title}`);
	plus.onclick = () => enqueue(t.id);
	const trash = el("button", "trash");
	trash.title = "Delete from library";
	trash.setAttribute("aria-label", `Delete ${t.tags.title} from library`);
	const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	icon.setAttribute("viewBox", "0 0 24 24");
	const path = document.createElementNS(icon.namespaceURI, "path");
	path.setAttribute("d", "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7");
	icon.append(path);
	trash.append(icon);
	trash.onclick = () => {
		deleting = t;
		get("deleteName").textContent = t.tags.title;
		get("deleteError").textContent = "";
		deletion.showModal();
	};
	row.append(drag, plus, trash);
}
let draft: number[] | undefined;
let previewUrl = "";
const preview = get("editPreview");
function releasePreview() {
	if (previewUrl) URL.revokeObjectURL(previewUrl);
	previewUrl = "";
	preview.textContent = "?";
}
function displayCover(data: ArrayBuffer) {
	releasePreview();
	if (!data.byteLength) return;
	const image = new Image();
	image.alt = "Cover preview";
	previewUrl = URL.createObjectURL(new Blob([data], { type: "image/jpeg" }));
	image.src = previewUrl;
	preview.replaceChildren(image);
}
function startCover(t: Track) {
	releasePreview();
	draft = undefined;
	if (t.cover)
		invoke<ArrayBuffer>("artwork", { id: t.id })
			.then((bytes) => {
				if (editor.open && editing === t && draft === undefined)
					displayCover(bytes);
			})
			.catch(note);
}
editor.onclose = () => {
	releasePreview();
	draft = undefined;
	editing = undefined;
};
get("openCuts").onclick = async () => {
	const track = editing;
	if (!track) return;
	try {
		if (playing && !(await transport("toggle"))) return;
		await arrange(track.id, track.tags.title, async (duration) => {
			track.duration = duration;
			const cell = get(`row${track.id}`).querySelector("time");
			if (cell) cell.textContent = time(duration);
			if (track === selected) {
				highlight(track);
				await transport("load");
			}
			get("editError").textContent = "Cuts and loops saved.";
		});
	} catch (e) {
		get("editError").textContent = String(e);
	}
};
get("changeCover").onclick = async () => {
	if (!editing) return;
	const change = await chooseCover(editing.tags.title, true);
	if (change === undefined) return;
	draft = change ?? [];
	displayCover(new Uint8Array(draft).buffer);
};

get("clearBpm").onclick = () => {
	input("editBpm").value = "";
};
const songImage = bannerPicker("song");
function add(t: Track) {
	register(t);
	library.set(t.id, t);
	get("empty").hidden = true;
	const row = el("div", "row"),
		button = el("button", "song"),
		edit = el("button", "editSong", "Edit");
	row.id = `row${t.id}`;
	button.onclick = (event) =>
		select(
			t,
			list.classList.contains("tiles") ||
				!!(event.target as Element).closest(".cover"),
		);
	row.addEventListener("click", (event) => {
		if (!(event.target as Element).closest("button")) void select(t);
	});
	edit.onclick = () => {
		editing = t;
		songImage.open(t.id, t.tags.title, t.banner);
		input("customMix").checked = !!t.mix;
		input("trackBoost").checked = (t.mix?.[0] ?? defaults.volume) > 100;
		input("trackVol").max = input("trackBoost").checked ? "500" : "100";
		input("trackVol").value = String(t.mix?.[0] ?? defaults.volume);
		input("trackPan").value = String(t.mix?.[1] ?? defaults.balance);
		refreshMixEditor();
		startCover(t);
		for (const [key, value] of Object.entries(t.tags))
			(form.elements.namedItem(key) as HTMLInputElement).value = String(
				value ?? "",
			);
		get("editError").textContent = "";
		editor.showModal();
	};
	row.append(
		button,
		el("span", "detail"),
		el("time", "", t.duration ? time(t.duration) : "—"),
		edit,
	);
	rowActions(t, row);
	list.append(row);
	bindBanner(row, "song", t.id, t.banner);
	render(t);
	get("count").textContent = `${++count} ${count === 1 ? "track" : "tracks"}`;
}
form.onsubmit = async (e) => {
	e.preventDefault();
	const t = editing;
	if (!t) return;
	const tags = {
		...Object.fromEntries(new FormData(form)),
		bpm: input("editBpm").valueAsNumber || null,
	} as Tags;
	tags.title = tags.title.trim();
	try {
		const songMix: Track["mix"] = input("customMix").checked
			? [input("trackVol").valueAsNumber, input("trackPan").valueAsNumber]
			: null;
		const banner = songImage.value();
		await invoke("edit", {
			id: t.id,
			tags,
			cover: draft,
			mix: songMix,
			banner,
		});
		if (banner !== undefined) {
			t.banner = !!banner.length;
			bindBanner(get(`row${t.id}`), "song", t.id, t.banner);
		}
		t.mix = songMix;
		if (t === selected) displayMix();
		if (draft !== undefined) t.cover = draft.length > 0;
		const changed = t.tags.bpm !== tags.bpm;
		t.tags = tags;
		if (changed) updateBpm(t.id, tags.bpm, tags);
		if (t === selected) lyricsTrack(t.id, tags.title);
		render(t);
		filterSongs();
		editor.close();
	} catch (err) {
		get("editError").textContent = String(err);
	}
};
get("close").onclick = () => editor.close();
const modes = {
	off: ["Repeat off", ""],
	songOnce: ["Repeat song once", "1×"],
	songForever: ["Repeat song forever", "∞"],
	playlistOnce: ["Repeat playlist once", "1×"],
	playlistForever: ["Repeat playlist forever", "∞"],
	leastPlayed: ["Shuffle least played · adaptive", "↓"],
	favorites: ["Shuffle favorites · adaptive", "♥"],
} as const;
type Mode = keyof typeof modes;
const order = Object.keys(modes) as Mode[];
let repeat: Mode = "off";
const loop = get<HTMLButtonElement>("repeat");
function showMode(mode: Mode) {
	repeat = mode;
	const [label, badge] = modes[mode];
	loop.dataset.mode = mode;
	loop.setAttribute("aria-label", `${label}. Click to change repeat mode`);
	get("loopTip").textContent = label;
	get("repeatCount").textContent = badge;
}
showMode("off");
loop.onclick = async () => {
	if (busy) return;
	busy = true;
	await transport(
		"repeat",
		undefined,
		order[(order.indexOf(repeat) + 1) % order.length],
	);
	busy = false;
};
function highlight(t: Track) {
	list.querySelector(".active")?.classList.remove("active");
	selected = t;
	displayMix();
	render(t);
	const row = get(`row${t.id}`);
	row.classList.add("active");
	if (!row.hidden) row.scrollIntoView({ block: "nearest" });
	seek.max = String(t.duration);
	seek.disabled = !t.duration;
	get("total").textContent = t.duration ? time(t.duration) : "—";
}
get("prevSong").onclick = () => control({ kind: "previous" });
get("nextSong").onclick = () => control({ kind: "next" });
function update(status: Status) {
	get<HTMLButtonElement>("prevSong").disabled = !status.id;
	get<HTMLButtonElement>("nextSong").disabled =
		!status.id && !status.pending?.length;
	const song = status.id ? library.get(status.id) : undefined;
	tempoTrack(status.id, song?.tags);
	lyricsTrack(status.id, song?.tags.title);
	lyricsPosition(status.position);
	progress(status.position);
	galleryClock(status.position, status.playing, beatInfo());
	if (status.mode && status.mode !== repeat) showMode(status.mode);
	if (status.id && status.id !== selected?.id) {
		const track = library.get(status.id);
		if (track) {
			highlight(track);
			play.disabled = false;
		}
	}
	if (status.failure) note(status.failure);
	playing = status.playing;
	spinArt(playing);
	schedulePoll();
	if (status.pending) {
		syncPanel(playing, status.pending);
		play.disabled = !selected && !status.pending?.length;
		pendingCount = status.pending.length;
	}

	play.setAttribute("aria-label", playing ? "Pause" : "Play");
	if (!seeking) {
		seek.value = String(status.position);
		const elapsed = time(status.position);
		if (get("elapsed").textContent !== elapsed)
			get("elapsed").textContent = elapsed;
	}
}
let pendingCount = 0;
let serial = 0;
async function transport(action: string, seconds?: number, mode?: Mode) {
	const n = ++serial;
	try {
		const result = await invoke<Status>("transport", {
			action,
			id: selected?.id,
			mode,
			tracks: action === "load" ? visibleIds() : undefined,
			seconds,
		});
		if (n === serial) update(result);
		return true;
	} catch (err) {
		note(err);
		return false;
	}
}
async function select(t: Track, instant = false) {
	if (busy) return;
	busy = true;
	highlight(t);
	playingScope = scope();
	play.disabled = true;
	seek.disabled = true;
	seeking = false;
	update({ playing: false, position: 0 });
	if (await transport("load")) {
		if (instant) await transport("toggle");
		play.disabled = false;
		seek.disabled = !t.duration;
	}
	busy = false;
}
play.onclick = async () => {
	if (!busy) {
		busy = true;
		if (!selected && pendingCount) await control({ kind: "next" });
		else await transport("toggle");
		busy = false;
	}
};
seek.oninput = () => {
	seeking = true;
	get("elapsed").textContent = time(seek.valueAsNumber);
};
seek.onchange = async () => {
	const pos = seek.valueAsNumber;
	seeking = false;
	await transport("seek", pos);
};
seek.onpointercancel = () => {
	seeking = false;
};
let pollTimer: number | undefined;
function schedulePoll() {
	clearTimeout(pollTimer);
	if (!playing || document.hidden) return;
	pollTimer = window.setTimeout(
		async () => {
			if (!busy && !seeking) await transport("status");
			schedulePoll();
		},
		document.hasFocus() ? (get("lyrics").hidden ? 320 : 120) : 1000,
	);
}
document.addEventListener("visibilitychange", schedulePoll);
const volume = input("volume"),
	boost = input("boost"),
	pan = input("pan");
let defaults = { volume: 100, balance: 0, boost: false };
function refreshMixEditor() {
	const v = input("trackVol"),
		p = input("trackPan");
	v.max = input("trackBoost").checked ? "500" : "100";
	get<HTMLFieldSetElement>("trackLevels").disabled =
		!input("customMix").checked;
	get("trackGain").textContent = `${v.value}%`;
	get("trackSide").textContent = p.valueAsNumber
		? `${p.valueAsNumber < 0 ? "L" : "R"} ${Math.abs(p.valueAsNumber)}`
		: "Center";
}
for (const id of ["trackVol", "trackBoost", "trackPan", "customMix"])
	input(id).oninput = refreshMixEditor;
function displayMix() {
	const custom = selected?.mix;
	boost.checked = custom ? custom[0] > 100 : defaults.boost;
	volume.max = boost.checked ? "500" : "100";
	volume.value = String(custom?.[0] ?? defaults.volume);
	pan.value = String(custom?.[1] ?? defaults.balance);
	mixLabels();
}
function mixLabels() {
	volume.max = boost.checked ? "500" : "100";
	const balance = pan.valueAsNumber;
	get("gain").textContent = `${volume.value}%`;
	get("side").textContent = balance
		? `${balance < 0 ? "L" : "R"} ${Math.abs(balance)}`
		: "Center";
}
function mix() {
	mixLabels();
	const balance = pan.valueAsNumber;
	if (!selected?.mix)
		defaults = { volume: volume.valueAsNumber, balance, boost: boost.checked };
	invoke("mix", {
		id: selected?.id,
		volume: volume.valueAsNumber,
		boost: boost.checked,
		balance,
	}).catch(note);
}
volume.oninput = boost.onchange = pan.oninput = mix;
get("reset").onclick = () => {
	pan.value = "0";
	mix();
};
async function bannerFrom(cover: number[]) {
	const image = await createImageBitmap(
		new Blob([new Uint8Array(cover)], { type: "image/jpeg" }),
	);
	try {
		const canvas = document.createElement("canvas");
		canvas.width = 1080;
		canvas.height = 120;
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;

		ctx.drawImage(
			image,
			0,
			(image.height - image.width / 9) / 2,
			image.width,
			image.width / 9,
			0,
			0,
			1080,
			120,
		);
		return Array.from(
			atob(canvas.toDataURL("image/jpeg", 0.88).split(",")[1]),
			(c) => c.charCodeAt(0),
		);
	} finally {
		image.close();
	}
}
async function estimateMissing(t: Track, errors: string[]) {
	const name = t.tags.title;
	if (localStorage.getItem("scanMissing") === "true" && !t.tags.bpm) {
		try {
			const [beat] = await invoke<[[number, number] | null, string | null]>(
				"analyze_bpm",
				{ id: t.id, alternate: false },
			);
			if (beat) {
				const bpm = Math.round(beat[0] * 10) / 10;
				await invoke("save_bpm", { id: t.id, bpm });
				t.tags.bpm = bpm;
			}
		} catch {
			errors.push(`${name} — imported without a BPM estimate`);
		}
	}
}
async function finishImport(t: Track, errors: string[]) {
	await estimateMissing(t, errors);
	add(t);
	await include(t);
}
let importing = false;
async function batch(paths: string[]) {
	if (importing || document.querySelector("dialog[open]") || !paths.length)
		return;
	importing = true;
	const errors: string[] = [];
	try {
		for (const path of paths) {
			const name = path.split(/[\\/]/).pop() || path;
			const art =
				localStorage.getItem("readArt") !== "false"
					? await invoke<ArrayBuffer>("embedded_art", { path }).catch(
							() => undefined,
						)
					: undefined;
			const cover = await chooseCover(name, false, 1, art);
			if (cover === undefined) break;
			note(
				/\.(mp4|mov|m4v|webm|mkv|avi|wmv|mpg|mpeg)$/i.test(name)
					? `Extracting audio from ${name}…`
					: `Importing ${name}…`,
			);
			try {
				const banner =
					cover && localStorage.getItem("makeBanner") === "true"
						? await bannerFrom(cover)
						: null;
				const t = await invoke<Track>("import", {
					path,
					cover,
					banner,
					readTags: localStorage.getItem("readTags") !== "false",
				});
				await finishImport(t, errors);
			} catch (err) {
				errors.push(`${name} — ${err}`);
			}
		}
		note(errors.join("\n"));
	} finally {
		importing = false;
	}
}
async function pick() {
	if (!importing) await batch(await invoke<string[]>("pick"));
}
async function init() {
	setupInfo(
		() => [...library.values()],
		() => selected?.id,
		async (id, data, art) => {
			const t = library.get(id);
			if (!t) throw Error("Song unavailable");
			const cover = art
				? await chooseCover(data.title || t.tags.title, false, 1, art)
				: null;
			if (cover === undefined) return false;
			const banner =
				cover && input("makeBanner").checked
					? await bannerFrom(cover)
					: undefined;
			const tags = {
				title: data.title || t.tags.title,
				artist: data.artist || t.tags.artist,
				genre: data.genre || t.tags.genre,
				year: data.year || t.tags.year,
				bpm: data.bpm ?? t.tags.bpm,
			};
			await invoke("edit", {
				id,
				tags,
				mix: t.mix,
				cover: cover ?? undefined,
				banner,
			});
			const old = t.tags.bpm;
			t.tags = tags;
			if (cover) t.cover = true;
			if (banner) {
				t.banner = true;
				bindBanner(get(`row${id}`), "song", id, true);
			}
			render(t);
			filterSongs();
			if (selected === t) lyricsTrack(id, tags.title);
			const errors: string[] = [];
			await estimateMissing(t, errors);
			if (old !== tags.bpm) updateBpm(id, tags.bpm, tags);
			if (errors.length) note(errors.join(" "));
			return true;
		},
	);
	get("add").onclick = get("browse").onclick = () => pick().catch(note);
	for (const t of await invoke<Track[]>("list")) add(t);
	await restore();
	studio(library);
	await connect(
		control,
		(id) => library.get(id)?.tags.title ?? "Unavailable track",
	);
	await webview.getCurrentWebview().onDragDropEvent(({ payload }) => {
		const clip = dragTarget(payload.type, payload.paths, payload.position);
		if (payload.type === "drop") {
			if (get<HTMLDialogElement>("crop").open) dropCover(payload.paths);
			else if (clip) dropClip(payload.paths[0]);
			else batch(payload.paths).catch(note);
		}
	});
}
async function checkRender() {
	const required = [
		"add",
		"switcher",
		"create",
		"theme",
		"options",
		"visualTab",
		"queueTab",
		"settingsTab",
		"speedTab",
		"rackTab",
		"tempoTab",
		"contourTab",
		"timegridTab",
		"clipTab",
		"lyricsTab",
		"openStats",
		"list",
		"volume",
		"pan",
		"play",
		"repeat",
	];
	const controls = required.map((id) => {
		const element = get(id);
		const box = element.getBoundingClientRect();
		const point = document.elementFromPoint(
			box.x + box.width / 2,
			box.y + box.height / 2,
		);
		if (
			!element.checkVisibility() ||
			box.width <= 0 ||
			box.height <= 0 ||
			!point ||
			!element.contains(point)
		)
			throw Error(`Control not visible: ${id}`);
		return id;
	});
	const background = getComputedStyle(document.documentElement).backgroundColor;
	const paint = performance.getEntriesByName("first-contentful-paint")[0];
	if (
		!paint ||
		!getComputedStyle(document.documentElement).getPropertyValue("--surface")
	)
		throw Error("No styled first paint");
	const checks = (await invoke<boolean>("smoke_mode"))
		? await (await import("./smoke.js"))
				.inspectControls(count)
				.catch((error) => ({ error: String(error) }))
		: undefined;
	await invoke("rendered", {
		detail: JSON.stringify({
			controls,
			checks,
			background,
			paint: paint.startTime,
			viewport: [innerWidth, innerHeight],
			tracks: count,
		}),
	});
}
async function startup() {
	await init();
	if (!PerformanceObserver.supportedEntryTypes.includes("paint")) return;
	const observer = new PerformanceObserver((entries) => {
		if (entries.getEntriesByName("first-contentful-paint").length) {
			observer.disconnect();
			requestAnimationFrame(() => checkRender().catch(console.error));
		}
	});
	observer.observe({ type: "paint", buffered: true });
}
startup().catch(note);
