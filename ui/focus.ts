const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const panel = get("toolPanel"),
	view = get("visual"),
	gallery = get("loops"),
	art = get("discArt");
const cover = get<HTMLInputElement>("circleCover"),
	spin = get<HTMLInputElement>("circleSpin");
const mode = get<HTMLSelectElement>("waveMode");
const radial = () => mode.value === "circle";
cover.checked = localStorage.getItem("circleCover") === "true";
spin.checked = localStorage.getItem("circleSpin") !== "false";
let current: number | undefined,
	hasArt = false,
	version = 0,
	playing = false;
function size() {
	const bare = gallery.classList.contains("bare") && !gallery.hidden;
	panel.style.setProperty(
		"--media-ratio",
		bare ? gallery.style.getPropertyValue("--ratio") || "1" : "1",
	);
}
function focus(section: HTMLElement, on: boolean) {
	section.classList.toggle("bare", on);
	size();
	panel.scrollTop = 0;
}
get("hideGallery").onclick = () => focus(gallery, true);
get("hideVisual").onclick = () => focus(view, true);
get("showGallery").onclick = () => focus(gallery, false);
get("showVisual").onclick = () => focus(view, false);
document.addEventListener("keydown", (e) => {
	if (e.key === "Escape" && !document.querySelector("dialog[open]")) {
		for (const section of [view, gallery])
			if (!section.hidden && section.classList.contains("bare"))
				focus(section, false);
	}
});
new MutationObserver(size).observe(gallery, {
	attributes: true,
	attributeFilter: ["style", "hidden"],
});
new MutationObserver(() => {
	if (!get("clipEmpty").hidden) focus(gallery, false);
}).observe(get("clipEmpty"), { attributes: true, attributeFilter: ["hidden"] });
function sync() {
	const show = radial() && cover.checked;
	get("circleOptions").hidden = !radial();
	spin.disabled = !cover.checked;
	art.hidden = !show;
	art.classList.toggle("spinning", spin.checked && playing);
	if (!radial() && view.classList.contains("bare")) focus(view, false);
}
async function load() {
	const request = ++version;
	sync();
	art.textContent = "?";
	if (!current || !hasArt || art.hidden) return;
	try {
		const bytes = await window.__TAURI__.core.invoke<ArrayBuffer>("artwork", {
			id: current,
		});
		if (request !== version) return;
		const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
		const img = new Image();
		img.alt = "Current song cover";
		try {
			img.src = url;
			await img.decode();
			if (request === version) art.replaceChildren(img);
		} finally {
			URL.revokeObjectURL(url);
		}
	} catch {
		if (request === version) art.textContent = "?";
	}
}
export function displayArt(id?: number, available = false) {
	current = id;
	hasArt = available;
	void load();
}
export function spinArt(running: boolean) {
	if (playing !== running) {
		playing = running;
		sync();
	}
}
cover.onchange = () => {
	localStorage.setItem("circleCover", String(cover.checked));
	void load();
};
spin.onchange = () => {
	localStorage.setItem("circleSpin", String(spin.checked));
	sync();
};
mode.addEventListener("input", () => void load());
sync();
queueMicrotask(sync);
