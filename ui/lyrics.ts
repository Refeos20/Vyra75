type Block = [string, string];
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
function draw() {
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
				const pane = get("toolPanel"),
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
		row.append(bar, body);
		list.append(row);
	});
}
add.onclick = () => {
	blocks.push(["", ""]);
	change();
	draw();
	list.lastElementChild?.querySelector("textarea")?.focus();
};
async function load() {
	const token = ++revision,
		id = current;
	list.replaceChildren();
	blocks = [];
	add.disabled = true;
	get("retryLyrics").hidden = true;
	info.textContent = id ? "Loading…" : "Select a song";
	if (!id || !visible) return;
	try {
		const values =
			dirty.get(id) ??
			failed.get(id) ??
			(await invoke<Block[]>("lyrics", { id }));
		if (token !== revision) return;
		blocks = structuredClone(values);
		get("retryLyrics").hidden = !failed.has(id);
		info.textContent = failed.has(id) ? "Unsaved changes" : "Autosave on";
		draw();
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
	if (show) void load();
}
