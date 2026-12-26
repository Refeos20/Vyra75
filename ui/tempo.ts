import { gridTempo } from "./lab.js";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const save = get<HTMLButtonElement>("saveBpm");
let tags: { bpm: number | null } | undefined;
save.onclick = async () => {
	const id = current,
		track = tags,
		value = bpm.valueAsNumber;
	if (!id || !track || !bpm.validity.valid || !Number.isFinite(value)) return;
	try {
		await invoke("save_bpm", { id, bpm: value });
		track.bpm = value;
		if (id === current) note.textContent = "BPM saved";
	} catch (e) {
		if (id === current) note.textContent = String(e);
	}
};
export function updateBpm(
	id: number,
	value: number | null,
	track: { bpm: number | null },
) {
	tempos.delete(id);
	if (current !== id) return;
	current = undefined;
	tempoTrack(id, track);
	if (!value) send();
}
const bpm = get<HTMLInputElement>("bpm");
const enabled = get<HTMLInputElement>("clickOn");
const note = get("tempoInfo");
const refresh = get<HTMLButtonElement>("detect");
const { invoke } = window.__TAURI__.core;
const volume = get<HTMLInputElement>("clickVolume");
const songKey = get("songKey");
const custom = get<HTMLInputElement>("sampleOn");
const choose = get<HTMLButtonElement>("pickSound");
const gain = get<HTMLInputElement>("sampleGain"),
	pulse = get<HTMLInputElement>("pulseRate"),
	tuning = get<HTMLInputElement>("samplePitch");
let loaded = false;
function labels() {
	get("sampleGainText").textContent = `${gain.value}%`;
	get("pulseRateText").textContent = `${pulse.valueAsNumber / 4}×`;
	get("samplePitchText").textContent = `${tuning.value} st`;
}
for (const slider of [gain, pulse, tuning]) {
	slider.value = localStorage.getItem(slider.id) ?? slider.value;
	slider.oninput = () => {
		labels();
		send();
	};
	slider.onchange = () => localStorage.setItem(slider.id, slider.value);
}
labels();
custom.onchange = send;
const clearSound = get<HTMLButtonElement>("clearSound");
async function sound(action: "choose" | "load" | "clear") {
	choose.disabled = clearSound.disabled = true;
	try {
		const name = await invoke<string | null>("click_sound", { action });
		if (action === "clear") {
			loaded = false;
			custom.checked = false;
			get("sampleName").textContent =
				"No sound selected · first 5 seconds · up to 12 MB";
			send();
			return;
		}
		if (!name) return;
		loaded = true;
		get("sampleName").textContent = `${name} · first 5 s`;
		if (action === "choose") {
			custom.checked = true;
			enabled.checked = false;
		}
		send();
	} catch (e) {
		note.textContent = String(e);
	} finally {
		choose.disabled = false;
		clearSound.disabled = !loaded;
	}
}
choose.onclick = () => void sound("choose");
clearSound.onclick = () => void sound("clear");
const keys = new Map<number, string>();
volume.value = localStorage.getItem("clickVolume") ?? "50";
get("clickValue").textContent = `${volume.value}%`;
volume.oninput = () => {
	get("clickValue").textContent = `${volume.value}%`;
	send();
};
volume.onchange = () => localStorage.setItem("clickVolume", volume.value);
let current: number | undefined;
let open = false;
let offset = 0;
let version = 0;
let busy = false;
type Tempo = { value: number; offset: number; manual: boolean };
const tempos = new Map<number, Tempo>();
function send() {
	save.disabled =
		!current || !bpm.validity.valid || !Number.isFinite(bpm.valueAsNumber);
	custom.disabled = !loaded || save.disabled;
	if (!current) return;
	const value = bpm.valueAsNumber;
	if (bpm.validity.valid && Number.isFinite(value)) gridTempo(value, offset);
	void invoke("control", {
		command: {
			kind: "beat",
			volume: enabled.checked ? volume.valueAsNumber : 0,
			custom: custom.checked && loaded ? gain.valueAsNumber : 0,
			pulse: pulse.valueAsNumber,
			tuning: tuning.valueAsNumber,
			id: current,
			bpm:
				(enabled.checked || custom.checked) &&
				bpm.validity.valid &&
				Number.isFinite(value)
					? value
					: 0,
			offset,
		},
	}).catch((e) => {
		note.textContent = String(e);
	});
}
function show(tempo: Tempo) {
	offset = tempo.offset;
	bpm.value = String(tempo.value);
	note.textContent = tempo.manual ? "Manual tempo" : "Detected tempo";
	enabled.disabled = false;
	send();
}
async function scan(alternate = false) {
	const id = current;
	if (!id || busy) return;
	const token = ++version;
	busy = true;
	refresh.disabled = true;
	note.textContent = "Detecting tempo and key…";
	try {
		const [beat, key] = await invoke<[[number, number] | null, string | null]>(
			"analyze_bpm",
			{
				alternate,
				id,
			},
		);
		if (token !== version) return;
		songKey.textContent = key ?? "Uncertain";
		keys.set(id, songKey.textContent);
		if (!alternate && tempos.has(id)) {
			note.textContent =
				tags?.bpm === tempos.get(id)?.value ? "Saved tempo" : "Manual tempo";
			return;
		}
		if (!beat) {
			note.textContent = "No steady beat found. Enter BPM manually.";
			return;
		}
		const [value, phase] = beat;
		const rounded = Math.round(value);
		const tempo = {
			value:
				Math.abs(value - rounded) < 0.12
					? rounded
					: Math.round(value * 10) / 10,
			offset: phase,
			manual: false,
		};
		tempos.set(id, tempo);
		show(tempo);
	} catch (e) {
		if (token === version) note.textContent = String(e);
	} finally {
		if (token === version) {
			busy = false;
			refresh.disabled = false;
		}
	}
}
export function beatInfo() {
	return { bpm: bpm.validity.valid ? bpm.valueAsNumber : 0, offset };
}
export function tempoPanel(visible: boolean) {
	open = visible;
	if (open && current && !keys.has(current)) void scan();
}
export function tempoTrack(id?: number, songTags?: { bpm: number | null }) {
	tags = songTags;
	if (id === current) return;
	current = id;
	songKey.textContent = id ? (keys.get(id) ?? "—") : "—";
	version++;
	busy = false;
	bpm.value = "";
	save.disabled = true;
	offset = 0;
	gridTempo(120, 0);
	refresh.disabled = bpm.disabled = !id;
	enabled.disabled = true;
	custom.disabled = true;
	note.textContent = id
		? "Enter BPM or detect the beat."
		: "Select a song to detect its tempo.";
	if (!id) return;
	if (tags?.bpm && tempos.get(id)?.value !== tags.bpm)
		tempos.set(id, { value: tags.bpm, offset: 0, manual: true });
	const saved = tempos.get(id);
	if (saved) {
		show(saved);
		if (tags?.bpm === saved.value) note.textContent = "Saved tempo";
		if (open && !keys.has(id)) void scan();
	} else if (
		open ||
		custom.checked ||
		enabled.checked ||
		get<HTMLInputElement>("gridOn").checked
	)
		void scan();
}
refresh.onclick = () => void scan(true);
enabled.onchange = send;
void sound("load");
bpm.oninput = () => {
	if (!current) return;
	version++;
	busy = false;
	refresh.disabled = false;
	const value = bpm.valueAsNumber;
	if (bpm.validity.valid && Number.isFinite(value)) gridTempo(value, offset);
	if (!bpm.validity.valid || !Number.isFinite(value)) {
		note.textContent = "Enter a tempo from 30 to 300 BPM.";
		send();
		return;
	}
	const tempo = { value, offset, manual: true };
	tempos.set(current, tempo);
	note.textContent = "Manual tempo";
	enabled.disabled = false;
	send();
};
