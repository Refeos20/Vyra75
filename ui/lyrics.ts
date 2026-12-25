import { activeCue, type Block, cueText, parseCue } from "./timing.js";

const get = (id: string) => document.getElementById(id) as HTMLElement;
const list = get("blocks"),
	info = get("lyricState"),
	add = get("addBlock") as HTMLButtonElement;
const { invoke } = window.__TAURI__.core;
let current: number | undefined,
	visible = false,
	revision = 0,
	blocks: Block[] = [];
const failed = new Map<number, Block[]>();
const dirty = new Map<number, Block[]>();
let saving = false;
async function save() {
	if (saving) return;
	saving = true;
	try {
		while (dirty.size) {
			const [id, snapshot] = [...dirty][0];
			try {
				await invoke("save_lyrics", { id, blocks: snapshot });
				if (dirty.get(id) === snapshot) {
					dirty.delete(id);
					if (current === id) info.textContent = "Saved";
				}
			} catch (e) {
				if (dirty.get(id) !== snapshot) continue;
				failed.set(id, snapshot);
				if (current === id) info.textContent = String(e);
				dirty.delete(id);
				if (current === id) get("retryLyrics").hidden = false;
			}
		}
	} finally {
		saving = false;
	}
}
function change() {
	if (!current) return;
	info.textContent = "Saving…";
	get("retryLyrics").hidden = true;
	failed.delete(current);
	dirty.set(current, structuredClone(blocks));
	void save();
}
get("retryLyrics").onclick = change;
function action(label: string, title: string, fn: () => void) {
	const el = document.createElement("button");
	el.textContent = label;
	el.title = title;
	el.type = "button";
	el.setAttribute("aria-label", title);
	el.onclick = fn;
	return el;
}
const section = get("lyrics"),
	reader = get("reader"),
	sheet = get("verses"),
	edit = get("lyricEdit") as HTMLButtonElement,
	expand = get("lyricExpand"),
	fit = get("lyricFit"),
	font = get("lyricSize") as HTMLInputElement;
let editing = false,
	ready = false,
	position = 0,
	active = -1,
	automatic = true;
function highlight(force = false) {
	if (!visible || !ready) return;
	const next = activeCue(blocks, position);
	if (!force && next === active) return;
	active = next;
	const host = editing ? list : sheet;
	host.querySelector(".singing")?.classList.remove("singing");
	const row = host.children[active] as HTMLElement | undefined;
	row?.classList.add("singing");
	if (editing) return;
	const bounds = reader.getBoundingClientRect(),
		target = row?.getBoundingClientRect();
	const delta = target
		? target.top - bounds.top - Math.max(0, (bounds.height - target.height) / 2)
		: 0;
	if (!target || target.top < bounds.top || target.bottom > bounds.bottom)
		reader.scrollTo({
			top: target ? reader.scrollTop + delta : 0,
			behavior:
				force ||
				document.documentElement.classList.contains("no-motion") ||
				matchMedia("(prefers-reduced-motion: reduce)").matches
					? "instant"
					: "smooth",
		});
}
function layout() {
	if (!visible || editing || !reader.clientWidth) return;
	const cols = Math.min(4, Math.max(1, Math.floor(reader.clientWidth / 265)));
	sheet.style.columnCount = String(
		automatic && (blocks.length > 1 || sheet.querySelector(".longVerse"))
			? cols
			: 1,
	);
	let size = font.valueAsNumber;
	if (automatic) {
		let lo = 11,
			hi = 25;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			sheet.style.fontSize = `${mid}px`;
			if (sheet.offsetHeight <= reader.clientHeight) lo = mid;
			else hi = mid - 1;
		}
		size = lo;
		font.value = String(size);
	}
	sheet.style.fontSize = `${size}px`;
	fit.setAttribute("aria-pressed", String(automatic));
	highlight(true);
}
new ResizeObserver(layout).observe(reader);
font.oninput = () => {
	automatic = false;
	layout();
};
fit.onclick = () => {
	automatic = true;
	layout();
};
function mode() {
	edit.textContent = editing ? "Read" : "Edit";
	edit.disabled = !ready;
	add.hidden = !editing;
	list.hidden = !editing;
	reader.hidden = editing;
	get("readTools").hidden = editing;
}
edit.onclick = () => {
	editing = !editing;
	draw();
};
function collapse() {
	if (section.matches(":popover-open")) section.hidePopover();
	section.removeAttribute("popover");
	section.style.removeProperty("width");
	section.style.removeProperty("height");
	expand.textContent = "Expand";
}
expand.onclick = () => {
	if (section.matches(":popover-open")) collapse();
	else {
		section.setAttribute("popover", "manual");
		section.showPopover();
		expand.textContent = "Restore";
	}
};
document.addEventListener("keydown", (e) => {
	if (
		e.key === "Escape" &&
		section.matches(":popover-open") &&
		!document.querySelector("dialog[open]")
	)
		collapse();
});
export function lyricsPosition(seconds: number) {
	position = Math.round(seconds * 1000);
	highlight();
}
function renderReader() {
	sheet.replaceChildren();
	if (!blocks.length)
		sheet.textContent = current
			? "Choose Edit to add lyrics."
			: "Select a song.";
	for (const [heading, body] of blocks) {
		const verse = document.createElement("section");
		if (body.length > 550 || body.split("\n").length > 14)
			verse.className = "longVerse";
		if (heading) {
			const label = document.createElement("strong");
			label.textContent = heading;
			verse.append(label);
		}
		verse.append(document.createTextNode(body));
		sheet.append(verse);
	}
	layout();
}
function timing(block: Block) {
	const bar = document.createElement("div"),
		field = document.createElement("input");
	bar.className = "cue";
	field.placeholder = "m:ss.sss";
	field.value = cueText(block[2]);
	field.setAttribute("aria-label", "Block start time in minutes and seconds");
	field.title = "Minutes:seconds or seconds. Clear to remove timing.";
	field.oninput = () =>
		field.setCustomValidity(
			parseCue(field.value) === undefined ? "Use m:ss.sss or seconds" : "",
		);
	field.onkeydown = (e) => {
		if (e.key === "Enter") field.blur();
	};
	field.onchange = () => {
		const value = parseCue(field.value);
		if (value === undefined) {
			info.textContent = "Invalid time. Use m:ss.sss or seconds.";
			field.setCustomValidity("");
			field.value = cueText(block[2]);
			return;
		}
		block[2] = value;
		field.value = cueText(value);
		change();
		highlight(true);
	};
	const stamp = action("Set to now", "Use current song position", async () => {
		const id = current;
		try {
			const state = await invoke<{ id?: number; position: number }>(
				"transport",
				{ action: "status" },
			);
			if (!id || id !== current || id !== state.id || !blocks.includes(block))
				return;
			block[2] = Math.round(state.position * 1000);
			field.value = cueText(block[2]);
			field.setCustomValidity("");
			change();
			lyricsPosition(state.position);
			highlight(true);
		} catch (e) {
			info.textContent = String(e);
		}
	});
	const clear = action("Clear", "Remove time", () => {
		field.value = "";
		field.setCustomValidity("");
		block[2] = null;
		change();
		highlight(true);
	});
	bar.append(field, stamp, clear);
	return bar;
}
function draw() {
	mode();
	if (!editing) {
		list.replaceChildren();
		renderReader();
		return;
	}
	sheet.replaceChildren();
	list.replaceChildren();
	add.disabled = !current || blocks.length >= 256;
	blocks.forEach((block, i) => {
		const row = document.createElement("article"),
			bar = document.createElement("div");
		const title = document.createElement("input"),
			body = document.createElement("textarea");
		title.placeholder = "Block title";
		title.value = block[0];
		title.maxLength = 100;
		body.placeholder = "Write lyrics…";
		body.rows = 3;
		body.value = block[1];
		body.maxLength = 20000;
		title.setAttribute("aria-label", "Block title");
		body.setAttribute("aria-label", "Lyrics");
		title.oninput = () => {
			block[0] = title.value;
			change();
		};
		body.oninput = () => {
			block[1] = body.value;
			change();
		};
		const grip = action("⠿", "Drag block or use arrow keys", () => {});
		const move = (to: number) => {
			if (to === i || to < 0 || to >= blocks.length) return;
			blocks.splice(i, 1);
			blocks.splice(to, 0, block);
			change();
			draw();
			list.children[to].querySelector("button")?.focus();
		};
		grip.onkeydown = (e) => {
			if (e.key === "ArrowUp" || e.key === "ArrowDown") {
				e.preventDefault();
				move(i + (e.key === "ArrowUp" ? -1 : 1));
			}
		};
		grip.onpointerdown = (e) => {
			if (e.button !== 0) return;
			grip.setPointerCapture(e.pointerId);
			row.classList.add("moving");
			let to = i;
			grip.onpointermove = (ev) => {
				const pane = list,
					r = pane.getBoundingClientRect();
				if (ev.clientY < r.top + 28) pane.scrollTop -= 14;
				if (ev.clientY > r.bottom - 28) pane.scrollTop += 14;
				to = 0;
				for (const item of list.children) {
					const box = item.getBoundingClientRect();
					if (item !== row && ev.clientY > box.top + box.height / 2) to++;
					item.classList.remove("above", "below");
				}
				if (to !== i)
					list.children[to].classList.add(to < i ? "above" : "below");
			};
			const finish = () => {
				grip.onpointermove = null;
				row.classList.remove("moving");
				for (const item of list.children)
					item.classList.remove("above", "below");
			};
			grip.onpointercancel = finish;
			grip.onpointerup = () => {
				finish();
				move(to);
			};
		};
		const copy = action("Copy", "Duplicate block", () => {
			blocks.splice(i + 1, 0, [...block]);
			change();
			draw();
			list.children[i + 1].querySelector("textarea")?.focus();
		});
		copy.disabled = blocks.length >= 256;
		const remove = action("×", "Delete block", () => {
			blocks.splice(i, 1);
			change();
			draw();
		});
		bar.append(grip, title, copy, remove);
		row.append(bar, body, timing(block));
		list.append(row);
	});
	highlight(true);
}
add.onclick = () => {
	blocks.push(["", "", null]);
	change();
	draw();
	list.lastElementChild?.querySelector("textarea")?.focus();
};
export function presentLyrics(values: Block[]) {
	ready = true;
	blocks = structuredClone(values);
	draw();
}
async function load() {
	const token = ++revision,
		id = current;
	ready = false;
	mode();
	list.replaceChildren();
	sheet.replaceChildren();
	blocks = [];
	add.disabled = true;
	get("retryLyrics").hidden = true;
	info.textContent = id ? "Loading…" : "Select a song";
	if (!visible) return;
	if (!id) {
		renderReader();
		return;
	}
	try {
		const values =
			dirty.get(id) ??
			failed.get(id) ??
			(await invoke<Block[]>("lyrics", { id }));
		if (token !== revision) return;
		presentLyrics(values);
		get("retryLyrics").hidden = !failed.has(id);
		info.textContent = failed.has(id) ? "Unsaved changes" : "Autosave on";
	} catch (e) {
		if (token === revision) info.textContent = String(e);
	}
}
export function lyricsTrack(id?: number, title?: string) {
	if (get("lyricSong").textContent !== (title ?? "Lyrics"))
		get("lyricSong").textContent = title ?? "Lyrics";
	if (current === id) return;
	current = id;
	void load();
}
export function lyricsPanel(show: boolean) {
	visible = show;
	if (!show) collapse();
	if (show) void load();
}
