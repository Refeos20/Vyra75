import { rank, type Song } from "./matching.js";

const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const button = (id: string) => get<HTMLButtonElement>(id);
const input = (id: string) => get<HTMLInputElement>(id);
const { invoke } = window.__TAURI__.core;
type Preview = {
	warning: string | null;
	direct: boolean;
	provider: string;
	thumbnail: string | null;
	title: string;
	artist: string;
};
export type ImportRequest = {
	url: string;
	audio: boolean;
	title: string;
	artist: string;
	id?: number;
	art?: ArrayBuffer;
};
export function linkPanel(
	songs: () => Song[],
	perform: (request: ImportRequest) => Promise<string>,
) {
	const url = input("trackUrl"),
		preview = get("linkPreview"),
		status = get("linkStatus"),
		picture = get<HTMLImageElement>("linkPicture"),
		matches = get<HTMLSelectElement>("matches"),
		title = input("sourceTitle"),
		artist = input("sourceArtist"),
		authorized = input("authorized");
	let art: ArrayBuffer | undefined,
		objectUrl = "",
		busy = false,
		checked = "";
	const controls = ["checkLink", "download", "useFile", "applyLink"];
	function enable() {
		for (const key of controls) button(key).disabled = busy;
		button("download").disabled = busy || !authorized.checked;
		button("applyLink").disabled = busy || !matches.value;
		url.disabled =
			title.disabled =
			artist.disabled =
			authorized.disabled =
			matches.disabled =
				busy;
	}
	function reset() {
		if (objectUrl) URL.revokeObjectURL(objectUrl);
		objectUrl = "";
		art = undefined;
		checked = "";
		picture.hidden = true;
		picture.removeAttribute("src");
		preview.hidden = true;
		authorized.checked = false;
		status.textContent = "";
		enable();
	}
	function method(link: boolean) {
		get("linkPane").hidden = !link;
		get("filePane").hidden = link;
		get("localMethod").setAttribute("aria-pressed", String(!link));
		get("linkMethod").setAttribute("aria-pressed", String(link));
		get("importResult").textContent = "";
		if (link) url.focus();
	}
	get("localMethod").onclick = () => method(false);
	get("linkMethod").onclick = () => method(true);
	url.oninput = reset;
	authorized.onchange = matches.onchange = enable;
	function suggest() {
		const choices = rank(songs(), title.value, artist.value);
		matches.replaceChildren(
			new Option(choices.length ? "Choose a song…" : "No local songs yet", ""),
		);
		for (const item of choices)
			matches.add(
				new Option(
					(item.score ? "Suggested · " : "") + item.name,
					String(item.id),
				),
			);
		if (choices[0]?.score && choices[0].score > (choices[1]?.score ?? 0))
			matches.value = String(choices[0].id);
		enable();
	}
	title.onchange = artist.onchange = suggest;
	async function run(note: string, fn: () => Promise<string>) {
		if (busy) return;
		busy = true;
		enable();
		status.textContent = note;
		get("importResult").textContent = "";
		try {
			status.textContent = await fn();
		} catch (e) {
			status.textContent = String(e);
		} finally {
			busy = false;
			enable();
		}
	}
	button("checkLink").onclick = () => {
		if (busy) return;
		reset();
		if (!url.value.trim()) {
			status.textContent =
				"Paste a YouTube, SoundCloud, Spotify or direct audio link.";
			return;
		}
		void run("Checking link…", async () => {
			const link = url.value.trim();
			const data = await invoke<Preview>("check_link", { url: link });
			checked = link;
			get("linkProvider").textContent = data.provider;
			get("linkTitle").textContent = data.warning
				? "Details unavailable. Retry or enter them below."
				: data.title;
			get("pageActions").hidden = data.direct;
			get("directActions").hidden = !data.direct;
			preview.hidden = false;
			if (!get("localImport").hidden && !get("linkPane").hidden)
				preview.scrollIntoView({ block: "nearest" });
			if (data.direct)
				return "Confirm before downloading. Only the audio copy is saved.";
			title.value = data.title;
			artist.value = data.artist;
			suggest();
			if (data.warning) return data.warning;
			if (
				data.thumbnail &&
				input("readArt").checked &&
				!get("localImport").hidden &&
				!get("linkPane").hidden
			) {
				try {
					art = await invoke<ArrayBuffer>("link_art", { url: data.thumbnail });
					objectUrl = URL.createObjectURL(new Blob([art]));
					picture.src = objectUrl;
					await picture.decode();
					picture.hidden = false;
				} catch {
					art = undefined;
					return "Cover unavailable. You can still use the details.";
				}
			}
			return "Review the details and choose your local audio. No audio comes from the track page.";
		});
	};
	url.onkeydown = (e) => {
		if (e.key === "Enter") button("checkLink").click();
	};
	function submit(audio: boolean, id?: number) {
		if (
			!checked ||
			url.value.trim() !== checked ||
			busy ||
			(audio && !authorized.checked)
		)
			return;
		if (!audio && !title.value.trim()) {
			status.textContent = "Enter a title.";
			return;
		}
		void run(audio ? "Downloading audio…" : "Preparing song…", async () => {
			const message = await perform({
				url: checked,
				audio,
				id,
				title: title.value.trim(),
				artist: artist.value.trim(),
				art: input("readArt").checked ? art : undefined,
			});
			if (message) {
				url.value = "";
				reset();
				return message;
			}
			return "Import cancelled.";
		});
	}
	button("download").onclick = () => submit(true);
	button("applyLink").onclick = () => {
		if (matches.value) submit(false, Number(matches.value));
	};
	button("useFile").onclick = () => submit(false);
}
