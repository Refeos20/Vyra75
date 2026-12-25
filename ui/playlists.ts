import { bannerPicker, bindBanner } from "./banners.js";

const picker = bannerPicker("playlist");
type Playlist = {
	banner: boolean;
	id: number;
	name: string;
	color: string;
	tracks: number[];
};
type Track = { id: number; tags: { title: string; artist: string } };
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const invoke = window.__TAURI__.core.invoke;
const dialog = get<HTMLDialogElement>("playlistEditor");
const title = get<HTMLInputElement>("playlistName");
const color = get<HTMLInputElement>("playlistColor");
const menu = get("choices");
const toggle = get("switcher");
const members = get("members");
const custom = get("customEmpty");
const tracks = new Map<number, Track>();
let all: number[] = [];
export function visibleIds() {
	return [...(current?.tracks ?? all)];
}
export function scope() {
	return current?.id ?? 0;
}
export function unregister(id: number) {
	tracks.delete(id);
	all = all.filter((n) => n !== id);
	for (const p of lists) p.tracks = p.tracks.filter((n) => n !== id);
	show(current);
}
export async function saveOrder(ids: number[]) {
	const p = current;
	if (p) {
		await invoke("save_playlist", { playlist: { ...p, tracks: ids } });
		p.tracks = ids;
	} else {
		await invoke("reorder", { ids });
		all = ids;
	}
	show(current);
}
let lists: Playlist[] = [];
let current: Playlist | undefined;
let editing: Playlist | undefined;
const countText = (n: number) => `${n} ${n === 1 ? "track" : "tracks"}`;
function closeMenu() {
	menu.hidden = true;
	toggle.setAttribute("aria-expanded", "false");
}
function show(list?: Playlist) {
	current = list;
	const parent = get("list");
	let next = parent.querySelector(".row");
	for (const id of visibleIds()) {
		const row = get(`row${id}`);
		if (!row) continue;
		if (row !== next) parent.insertBefore(row, next);
		next = row.nextElementSibling;
	}
	closeMenu();
	const ids = list ? new Set(list.tracks) : null;
	let count = 0;
	for (const id of tracks.keys()) {
		const visible = !ids || ids.has(id);
		const row = get(`row${id}`);
		if (row.hidden === visible) row.hidden = !visible;
		if (visible) count++;
	}
	const empty = document.getElementById("empty");
	if (empty) empty.hidden = !!list || tracks.size > 0;
	custom.hidden = !list || count > 0;
	get("heading").textContent = list?.name ?? "All songs";
	get("count").textContent = countText(count);
	get("manage").hidden = !list;
	get("panel").style.setProperty("--playlist", list?.color ?? "var(--accent)");
	for (const node of Array.from(menu.children))
		bindBanner(node as HTMLElement, "playlist", 0, false);
	bindBanner(toggle, "playlist", list?.id ?? 0, !!list?.banner);
	menu.replaceChildren();
	for (const item of [undefined, ...lists]) {
		const option = document.createElement("button");
		option.type = "button";
		option.setAttribute("aria-pressed", String(list === item));
		const dot = document.createElement("i");
		dot.style.backgroundColor = item?.color ?? "var(--accent)";
		const label = document.createElement("b");
		label.textContent = item?.name ?? "All songs";
		const count = document.createElement("small");
		count.textContent = String(item?.tracks.length ?? tracks.size);
		option.append(dot, label, count);
		option.onclick = () => {
			show(item);
			toggle.focus();
		};
		menu.append(option);
		if (item?.banner) bindBanner(option, "playlist", item.id, true);
	}
}
export async function restore() {
	lists = await invoke<Playlist[]>("playlists");
	show();
}
export function register(t: Track) {
	tracks.set(t.id, t);
	all.push(t.id);
}
export async function include(t: Track) {
	if (current) {
		const updated = { ...current, tracks: [...current.tracks, t.id] };
		try {
			await invoke("save_playlist", { playlist: updated });
			current.tracks = updated.tracks;
		} catch (e) {
			show(current);
			throw Error(`Imported to All songs only. ${e}`);
		}
	}
	show(current);
}
toggle.onclick = () => {
	menu.hidden = !menu.hidden;
	toggle.setAttribute("aria-expanded", String(!menu.hidden));
	if (!menu.hidden) menu.querySelector("button")?.focus();
};
document.addEventListener("click", (e) => {
	if (!get("selector").contains(e.target as Node)) closeMenu();
});
menu.onkeydown = (e) => {
	if (e.key === "Escape") {
		closeMenu();
		toggle.focus();
	}
};
function edit(p?: Playlist) {
	editing = p;
	picker.open(p?.id ?? 0, p?.name ?? "New playlist", !!p?.banner);
	title.oninput = () => {
		get("playlistPreview").textContent = title.value || "New playlist";
	};
	get("playlistTitle").textContent = p ? "Edit playlist" : "New playlist";
	get("savePlaylist").textContent = p ? "Save changes" : "Create playlist";
	get("removePlaylist").hidden = !p;
	get("removePlaylist").textContent = "Delete";
	get("playlistError").textContent = "";
	title.value = p?.name ?? "";
	color.value =
		p?.color ??
		`#${Array.from({ length: 3 }, () => Math.floor(85 + Math.random() * 171).toString(16)).join("")}`;
	const ids = new Set(p?.tracks);
	members.replaceChildren();
	if (!tracks.size) members.textContent = "Import audio to add tracks later.";
	for (const id of new Set([...(p?.tracks ?? []), ...all])) {
		const t = tracks.get(id);
		if (!t) continue;
		const label = document.createElement("label");
		const check = document.createElement("input");
		check.type = "checkbox";
		check.value = String(t.id);
		check.checked = ids.has(t.id);
		const text = document.createElement("b");
		text.textContent = [t.tags.title, t.tags.artist]
			.filter(Boolean)
			.join(" · ");
		label.append(check, text);
		members.append(label);
	}
	dialog.showModal();
	title.focus();
}
get("create").onclick = () => edit();
get("manage").onclick = get("chooseTracks").onclick = () => edit(current);
get("cancelPlaylist").onclick = () => dialog.close();
get<HTMLFormElement>("playlistForm").onsubmit = async (e) => {
	e.preventDefault();
	const playlist = {
		id: editing?.id ?? null,
		name: title.value.trim(),
		color: color.value,
		tracks: Array.from(
			members.querySelectorAll<HTMLInputElement>("input:checked"),
			(el) => Number(el.value),
		),
	};
	const button = get<HTMLButtonElement>("savePlaylist");
	button.disabled = true;
	try {
		const image = picker.value();
		const id = await invoke<number>("save_playlist", {
			playlist: { ...playlist, image },
		});
		const updated = {
			...playlist,
			id,
			banner: image === undefined ? !!editing?.banner : image.length > 0,
		};
		lists = editing
			? lists.map((p) => (p.id === id ? updated : p))
			: [...lists, updated];
		show(updated);
		dialog.close();
	} catch (err) {
		get("playlistError").textContent = String(err);
	} finally {
		button.disabled = false;
	}
};
get("removePlaylist").onclick = async () => {
	if (!editing) return;
	if (get("removePlaylist").textContent === "Delete") {
		get("removePlaylist").textContent = "Confirm delete";
		get("playlistError").textContent =
			"Delete this playlist? Its tracks will stay in All songs.";
		return;
	}
	try {
		await invoke("delete_playlist", { id: editing.id });
		lists = lists.filter((p) => p.id !== editing?.id);
		show();
		dialog.close();
	} catch (err) {
		get("playlistError").textContent = String(err);
	}
};
