import { gridTempo } from "./lab.js";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const bpm = get<HTMLInputElement>("bpm");
const enabled = get<HTMLInputElement>("clickOn");
const note = get("tempoInfo");
const refresh = get<HTMLButtonElement>("detect");
const { invoke } = window.__TAURI__.core;
const volume = get<HTMLInputElement>("clickVolume");
const songKey = get("songKey");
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
	if (!current) return;
	const value = bpm.valueAsNumber;
	if (bpm.validity.valid && Number.isFinite(value)) gridTempo(value, offset);
	void invoke("control", {
		command: {
			kind: "beat",
			volume: volume.valueAsNumber,
			id: current,
			bpm:
				enabled.checked && bpm.validity.valid && Number.isFinite(value)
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
export function tempoPanel(visible: boolean) {
	open = visible;
	if (open && current && !tempos.has(current)) void scan();
}
export function tempoTrack(id?: number) {
	if (id === current) return;
	current = id;
	songKey.textContent = id ? (keys.get(id) ?? "—") : "—";
	version++;
	busy = false;
	bpm.value = "";
	offset = 0;
	gridTempo(120, 0);
	refresh.disabled = bpm.disabled = !id;
	enabled.disabled = true;
	note.textContent = id
		? "Enter BPM or detect the beat."
		: "Select a song to detect its tempo.";
	if (!id) return;
	const saved = tempos.get(id);
	if (saved) show(saved);
	else if (open || enabled.checked || get<HTMLInputElement>("gridOn").checked)
		void scan();
}
refresh.onclick = () => void scan(true);
enabled.onchange = send;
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
