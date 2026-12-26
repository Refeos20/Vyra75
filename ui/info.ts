type Detail = {
	title: string;
	artist: string;
	genre: string;
	year: string;
	bpm: number | null;
};
type Preview = Detail & { provider: string; thumbnail: string | null };
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const { invoke } = window.__TAURI__.core;
export function setupInfo(
	songs: () => { id: number; tags: Detail }[],
	current: () => number | undefined,
	apply: (id: number, values: Detail, image?: ArrayBuffer) => Promise<boolean>,
) {
	for (const key of ["readTags", "readArt", "makeBanner", "scanMissing"]) {
		const field = input(key);
		field.checked =
			localStorage.getItem(key) === null
				? field.defaultChecked
				: localStorage.getItem(key) === "true";
		field.onchange = () => localStorage.setItem(key, String(field.checked));
	}
	const url = input("infoUrl"),
		matches = get<HTMLSelectElement>("infoSong"),
		result = get("infoResult"),
		lookup = get<HTMLButtonElement>("lookupInfo"),
		save = get<HTMLButtonElement>("applyInfo"),
		state = get("infoStatus"),
		picture = get<HTMLImageElement>("infoPicture");
	let art: ArrayBuffer | undefined;
	function reset() {
		result.hidden = true;
		art = undefined;
		picture.hidden = true;
		URL.revokeObjectURL(picture.src);
		picture.removeAttribute("src");
		state.textContent = "";
	}
	url.oninput = reset;
	url.onkeydown = (e) => {
		if (e.key === "Enter") lookup.click();
	};
	lookup.onclick = async () => {
		reset();
		lookup.disabled = url.disabled = true;
		state.textContent = "Looking up details…";
		try {
			const item = await invoke<Preview>("check_link", {
				url: url.value.trim(),
			});
			const clean = (s: string) =>
				s
					.toLowerCase()
					.replace(/[^\p{L}\p{N}]+/gu, " ")
					.trim();
			const target = clean(item.title);
			const list = songs()
				.map((s) => ({
					...s,
					match:
						clean(s.tags.title) === target ||
						(clean(s.tags.title).length > 3 &&
							target.includes(clean(s.tags.title))),
				}))
				.sort((a, b) => Number(b.match) - Number(a.match));
			matches.replaceChildren(
				new Option("Select a library song", ""),
				...list.map(
					(s) =>
						new Option(
							[s.tags.title, s.tags.artist].filter(Boolean).join(" · "),
							String(s.id),
						),
				),
			);
			matches.value = String(list.find((s) => s.match)?.id ?? current() ?? "");
			for (const k of ["title", "artist", "genre", "year", "bpm"] as const)
				input("meta-" + k).value = String(item[k] ?? "");
			state.textContent =
				item.provider + " · Check the artist and selected song before saving.";
			if (
				item.thumbnail &&
				input("readArt").checked &&
				!get("songInfo").hidden
			) {
				try {
					art = await invoke<ArrayBuffer>("link_art", { url: item.thumbnail });
					picture.src = URL.createObjectURL(new Blob([art]));
					await picture.decode();
					picture.hidden = false;
				} catch {
					art = undefined;
					state.textContent =
						"Cover unavailable. You can still apply the details.";
				}
			}
			result.hidden = false;
		} catch (e) {
			state.textContent = String(e);
		} finally {
			lookup.disabled = url.disabled = false;
		}
	};
	save.onclick = async () => {
		const id = Number(matches.value);
		if (!id) {
			state.textContent = "Choose a song in your library.";
			return;
		}
		if (
			!input("meta-bpm").reportValidity() ||
			!input("meta-year").reportValidity()
		)
			return;
		lookup.disabled = url.disabled = save.disabled = true;
		try {
			const values = {
				title: input("meta-title").value.trim(),
				artist: input("meta-artist").value.trim(),
				genre: input("meta-genre").value.trim(),
				year: input("meta-year").value,
				bpm: input("meta-bpm").valueAsNumber || null,
			};
			if (await apply(id, values, input("readArt").checked ? art : undefined)) {
				reset();
				url.value = "";
				state.textContent = "Song details saved.";
			}
		} catch (e) {
			state.textContent = String(e);
		} finally {
			lookup.disabled = url.disabled = save.disabled = false;
		}
	};
}
