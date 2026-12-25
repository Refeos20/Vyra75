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
	const center = (node: Element) => {
		const box = node.getBoundingClientRect();
		return box.left + box.width / 2;
	};
	const repeat = find("repeat");
	requireState(
		Math.abs(
			center(repeat) - center(repeat.querySelector("svg") as SVGElement),
		) < 1,
		"Repeat alignment",
	);
	requireState(
		visible("visual") && find("wave").childElementCount === 42,
		"Visualizer",
	);
	find("options").click();
	requireState(
		visible("effects") &&
			find("effects").querySelectorAll("input").length === 6,
		"Effects",
	);
	find("options").click();
	find("settingsTab").click();
	requireState(
		visible("direction") && visible("fade") && !visible("visual"),
		"Playback panel",
	);
	find("queueTab").click();
	requireState(visible("queue"), "Queue panel");
	if (expected) {
		const row = document.querySelector<HTMLElement>(".row:not([hidden])");
		if (!row) throw Error("No visible track");
		requireState(!!row.querySelector(".grip"), "Reordering handle");
		row.querySelector<HTMLButtonElement>(".trash")?.click();
		requireState(visible("deleteDialog"), "Delete confirmation");
		find("keep").click();
		row.querySelector<HTMLButtonElement>(".addQueue")?.click();
		for (let n = 0; n < 100 && find("queueSize").textContent !== "1"; n++)
			await new Promise((r) => setTimeout(r, 20));
		requireState(find("queueSize").textContent === "1", "Enqueue");
		find("clearQueue").click();
		for (let n = 0; n < 100 && find("queueSize").textContent !== "0"; n++)
			await new Promise((r) => setTimeout(r, 20));
		requireState(find("queueSize").textContent === "0", "Clear");
	}
	find("visualTab").click();
	const sky = find("galaxy");
	requireState(
		getComputedStyle(find("disc"), "::before").backgroundImage.includes(
			"galaxy.png",
		) && sky.querySelectorAll(".star").length > 20,
		"Missing galaxy",
	);
	const moving =
		!document.documentElement.matches(
			".no-motion,.no-showSky,.no-rotate,.no-twinkle",
		) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
	if (moving) {
		const animations = sky.getAnimations({ subtree: true });
		const initial = Number(animations[0]?.currentTime);
		await new Promise((resolve) => setTimeout(resolve, 150));
		requireState(
			animations.length > 2 && Number(animations[0].currentTime) > initial,
			"Galaxy motion stalled",
		);
	}
	requireState(
		!document.querySelector("strong svg") &&
			Number.parseFloat(
				getComputedStyle(document.querySelector("strong") as HTMLElement)
					.fontSize,
			) > 26,
		"Title size",
	);
	const loop = find("repeat");
	for (const mode of [
		"songOnce",
		"songForever",
		"playlistOnce",
		"playlistForever",
		"off",
	]) {
		loop.click();
		for (let n = 0; n < 100 && loop.dataset.mode !== mode; n++)
			await new Promise((resolve) => setTimeout(resolve, 20));
		requireState(
			loop.dataset.mode === mode && !!find("loopTip").textContent,
			"Repeat control",
		);
	}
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
	return {
		moving,
		repeat: true,
		art: art.naturalWidth,
		hue: true,
		playlist: true,
	};
}
