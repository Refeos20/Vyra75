// Run only with the explicit debug smoke-test flag. Never write to the user's library.
export async function inspectControls(expected: number) {
	const find = (id: string) => document.getElementById(id) as HTMLElement;
	const visible = (id: string) =>
		find(id).checkVisibility() && find(id).offsetWidth > 0;
	const requireState = (pass: boolean, reason: string) => {
		if (!pass) throw Error(reason);
	};
	const art = new Image();
	art.src = "galaxy.png";
	await art.decode();
	requireState(
		getComputedStyle(find("galaxy")).backgroundImage.includes("galaxy.png"),
		"Missing backdrop",
	);
	find("theme").click();
	const slider = find("hue") as HTMLInputElement;
	const previous = slider.value;
	slider.value = previous === "80" ? "160" : "80";
	slider.dispatchEvent(new Event("input"));
	requireState(
		!find("spectrum").inert &&
			document.documentElement.style.getPropertyValue("--hue") === slider.value,
		"Hue change failed",
	);
	slider.value = previous;
	slider.dispatchEvent(new Event("input"));
	find("theme").click();
	find("switcher").click();
	requireState(
		visible("choices") &&
			find("choices").firstElementChild?.textContent?.includes("All songs") ===
				true,
		"All songs missing",
	);
	find("switcher").click();
	find("create").click();
	requireState(
		visible("playlistName") &&
			visible("playlistColor") &&
			!visible("removePlaylist") &&
			find("members").querySelectorAll("input").length === expected,
		"New playlist form failed",
	);
	find("cancelPlaylist").click();
	return { art: art.naturalWidth, hue: true, playlist: true };
}
