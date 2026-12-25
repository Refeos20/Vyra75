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
	for (const key of controls) root.classList.toggle(`no-${key}`, !active(key));
	for (const key of ["rotate", "twinkle"])
		input(key).disabled =
			!active("motion") || !active("showSky") || reduce.matches;
	refreshMeter();
}
let panel = "visual";
function activate(name: string) {
	panel = name;
	for (const tab of tabs) {
		const id = tab.dataset.panel as string;
		tab.setAttribute("aria-pressed", String(name === id));
		get(id).hidden = name !== id;
	}
	refreshMeter();
}
for (const button of tabs)
	button.onclick = () => activate(button.dataset.panel as string);

let playing = false;
let timer: number | undefined;
let sampling = false;
const bars = Array.from({ length: 42 }, () => {
	const el = document.createElement("span");
	get("wave").append(el);
	return el;
});
const history = bars.map(() => [0, 0]);
function draw() {
	for (const [i, bar] of bars.entries()) {
		const [l, r] = history[i];
		bar.style.setProperty("--l", `${Math.sqrt(l) * 47}%`);
		bar.style.setProperty("--r", `${Math.sqrt(r) * 47}%`);
	}
}
async function sample() {
	if (sampling) return;
	sampling = true;
	try {
		const data = await invoke<number[]>("meter", { enabled: true });
		if (timer !== undefined) {
			history.shift();
			history.push(data);
			draw();
		}
	} catch {
		get("live").textContent = "Unavailable";
	} finally {
		sampling = false;
	}
}
function refreshMeter() {
	const on = active("levels") && active("motion") && !reduce.matches;
	const run = on && playing && panel === "visual" && !document.hidden;
	get("live").textContent = !on ? "Off" : playing ? "Live" : "Idle";
	if (run && timer === undefined) {
		timer = window.setInterval(sample, 65);
	}
	if (!run && timer !== undefined) {
		clearInterval(timer);
		timer = undefined;
		invoke("meter", { enabled: false }).catch(console.error);
		history.fill([0, 0]);
		draw();
	}
}
document.addEventListener("visibilitychange", refreshMeter);
reduce.onchange = applyEffects;
applyEffects();

const dir = get<HTMLSelectElement>("direction");
dir.value = localStorage.getItem("direction") || "down";
input("fade").checked = localStorage.getItem("fade") === "true";
export type Command = {
	kind: string;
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
		});
		localStorage.setItem("direction", dir.value);
		localStorage.setItem("fade", String(active("fade")));
	};
	dir.onchange = input("fade").onchange = save;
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
