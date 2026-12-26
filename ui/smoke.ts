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
	const icon = find("play").querySelector("svg") as SVGElement;
	requireState(
		Math.abs(center(find("play")) - center(icon)) < 1 &&
			Math.abs(
				find("play").getBoundingClientRect().top +
					22 -
					icon.getBoundingClientRect().top -
					11,
			) < 1,
		"Play icon alignment",
	);
	const enterSearch = (id: string, value: string) => {
		const field = find(id) as HTMLInputElement;
		field.value = value;
		field.dispatchEvent(new Event("input"));
	};
	const repeat = find("repeat");
	requireState(
		Math.abs(
			center(repeat) - center(repeat.querySelector("svg") as SVGElement),
		) < 1,
		"Repeat alignment",
	);
	requireState(
		visible("visual") &&
			visible("wave") &&
			visible("waveMode") &&
			visible("strength"),
		"Visualizer",
	);
	const mode = find("waveMode") as HTMLSelectElement;
	const wave = find("wave") as HTMLCanvasElement;
	const ctx = wave.getContext("2d") as CanvasRenderingContext2D;
	const original = mode.value;
	const pixel = (y: number) => ctx.getImageData(8, y, 1, 1).data[3];
	mode.value = "ground";
	mode.dispatchEvent(new Event("input"));
	requireState(pixel(148) > 0 && pixel(75) === 0, "Ground mode");
	mode.value = "ceiling";
	mode.dispatchEvent(new Event("input"));
	requireState(pixel(1) > 0 && pixel(148) === 0, "Ceiling mode");
	mode.value = "circle";
	mode.dispatchEvent(new Event("input"));
	requireState(
		wave.width === wave.height && ctx.getImageData(256, 147, 1, 1).data[3] > 0,
		"Circle mode",
	);
	requireState(visible("circleOptions"), "Circular cover options");
	find("hideVisual").click();
	requireState(
		!visible("waveMode") && visible("wave") && visible("showVisual"),
		"Clean circular view",
	);
	find("showVisual").click();
	mode.value = "center";
	mode.dispatchEvent(new Event("input"));
	requireState(pixel(75) > 0 && pixel(148) === 0, "Center mode");
	mode.value = original;
	mode.dispatchEvent(new Event("input"));
	const power = find("strength") as HTMLInputElement;
	const strength = power.value;
	power.value = "155";
	power.dispatchEvent(new Event("input"));
	requireState(find("strengthText").textContent === "100%", "Visualizer power");
	power.value = strength;
	power.dispatchEvent(new Event("input"));
	find("options").click();
	requireState(
		visible("effects") &&
			find("effects").querySelectorAll("input").length === 7 &&
			visible("allVisuals") &&
			visible("prevSong") &&
			visible("nextSong"),
		"Effects",
	);
	find("options").click();
	find("settingsTab").click();
	requireState(
		visible("direction") && visible("fade") && !visible("visual"),
		"Playback panel",
	);
	const context = new MouseEvent("contextmenu", {
		bubbles: true,
		cancelable: true,
	});
	find("settings").dispatchEvent(context);
	requireState(context.defaultPrevented, "Browser context menu");
	requireState(
		find("speedTab").getBoundingClientRect().top >
			find("settingsTab").getBoundingClientRect().top,
		"Speed row",
	);
	find("speedTab").click();
	const speed = find("rate") as HTMLInputElement;
	requireState(
		visible("speed") &&
			speed.valueAsNumber === 1 &&
			speed.min === "0.1" &&
			speed.max === "10",
		"Speed range",
	);
	find("linked").click();
	requireState(!(find("pitch") as HTMLInputElement).disabled, "Pitch locked");
	find("linked").click();
	find("slower").click();
	requireState(find("rateText").textContent === "0.9×", "Speed change");
	find("normalRate").click();
	requireState(find("rateText").textContent === "1.0×", "Speed reset");
	find("queueTab").click();
	requireState(visible("queue"), "Queue panel");
	if (expected) {
		const row = document.querySelector<HTMLElement>(".row:not([hidden])");
		if (!row) throw Error("No visible track");
		find("songFindToggle").click();
		enterSearch("songFind", "__no_track_9275__");
		requireState(row.hidden && visible("songFindEmpty"), "Library filter");
		enterSearch("songFind", row.querySelector("b")?.textContent ?? "");
		requireState(!row.hidden, "Title search");
		find("songFindToggle").click();
		const grid = find("list").classList.contains("tiles");
		if (!grid) find("shelf").click();
		const list = find("list");
		const before = list.style.width;
		try {
			for (const width of [300, 425, 550, 720]) {
				list.style.width = `${width}px`;
				const box = (selector: string) =>
					(row.querySelector(selector) as HTMLElement).getBoundingClientRect();
				const cover = box(".cover"),
					title = box("b"),
					artist = box(".info");
				requireState(
					cover.width >= 125 &&
						Math.abs(cover.width - cover.height) < 1 &&
						list.scrollWidth <= list.clientWidth + 1,
					`Square covers at ${width}`,
				);
				requireState(
					title.top >= cover.bottom &&
						artist.top >= title.bottom &&
						artist.height > 0 &&
						artist.bottom <= row.getBoundingClientRect().bottom + 1,
					`Grid labels at ${width}`,
				);
			}
		} finally {
			list.style.width = before;
			find("shelf").click();
		}
		requireState(!!row.querySelector(".grip"), "Reordering handle");
		find("shelf").click();
		const tileAction = (action: string) => {
			row.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					clientX: innerWidth - 1,
					clientY: innerHeight - 1,
				}),
			);
			const bounds = find("tileMenu").getBoundingClientRect();
			requireState(
				visible("tileMenu") &&
					bounds.right <= innerWidth &&
					bounds.bottom <= innerHeight,
				"Grid menu position",
			);
			find("tileMenu")
				.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)
				?.click();
		};
		tileAction("trash");
		requireState(visible("deleteDialog"), "Delete confirmation");
		find("keep").click();
		tileAction("editSong");
		requireState(visible("changeCover"), "Cover editor missing");
		await find("openCuts").onclick?.(new PointerEvent("click"));
		requireState(
			visible("timeline") && visible("saveRanges") && visible("listenJoin"),
			"Song editor",
		);
		const timeline = find("timeline");
		const box = timeline.getBoundingClientRect();
		const initialSelection = (find("fromTime") as HTMLInputElement).value;
		timeline.dispatchEvent(
			new WheelEvent("wheel", {
				deltaY: -120,
				clientX: box.left + box.width / 2,
			}),
		);
		requireState(
			(find("arrZoom") as HTMLInputElement).valueAsNumber > 1 &&
				(find("fromTime") as HTMLInputElement).value === initialSelection,
			"Zoom without editing",
		);
		find("cancelCuts").click();
		find("songBanner").click();
		requireState(
			visible("preview") &&
				(find("preview") as HTMLCanvasElement).width === 1080,
			"Song banner preview",
		);
		find("cancel").click();
		await new Promise((r) => setTimeout(r, 40));
		find("changeCover").click();
		requireState(
			visible("preview") && find("skip").textContent === "Remove cover",
			"Cover crop missing",
		);
		find("cancel").click();
		find("close").click();
		tileAction("addQueue");
		find("shelf").click();
		for (let n = 0; n < 100 && find("queueSize").textContent !== "1"; n++)
			await new Promise((r) => setTimeout(r, 20));
		requireState(find("queueSize").textContent === "1", "Enqueue");
		find("clearQueue").click();
		for (let n = 0; n < 100 && find("queueSize").textContent !== "0"; n++)
			await new Promise((r) => setTimeout(r, 20));
		requireState(find("queueSize").textContent === "0", "Clear");
		if (grid) find("shelf").click();
	}
	find("visualTab").click();
	const sky = find("galaxy");
	requireState(
		getComputedStyle(find("spiral")).maskImage.includes("galaxy.png") &&
			sky.querySelectorAll(".star").length > 20,
		"Missing galaxy",
	);
	const moving =
		!document.documentElement.matches(
			".no-motion,.no-showSky,.no-rotate,.no-twinkle",
		) && !matchMedia("(prefers-reduced-motion: reduce)").matches;
	if (moving) {
		const before = find("spiral").style.transform;
		await new Promise((resolve) => setTimeout(resolve, 650));
		requireState(
			before !== find("spiral").style.transform,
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
		"leastPlayed",
		"favorites",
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
	const surfaces = () =>
		["panel", "toolPanel", "settingsTab", "editor", "effects"].map(
			(id) => getComputedStyle(find(id)).background,
		);
	const prior = surfaces();
	slider.value = previous === "80" ? "160" : "80";
	slider.dispatchEvent(new Event("input"));
	requireState(
		!find("spectrum").inert &&
			document.documentElement.style.getPropertyValue("--hue") === slider.value,
		"Hue change failed",
	);
	await new Promise((resolve) => setTimeout(resolve, 240));
	requireState(
		surfaces().every((value, i) => value !== prior[i]),
		"Fixed theme color",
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
	if (expected) {
		const member = find("members").querySelector("input") as HTMLInputElement;
		member.checked = true;
		find("memberFindToggle").click();
		enterSearch("memberFind", "__no_track_9275__");
		requireState(
			!member.checkVisibility() && visible("memberFindEmpty"),
			"Playlist filter",
		);
		find("memberFindToggle").click();
		requireState(
			member.checked && member.checkVisibility(),
			"Preserve playlist selection",
		);
		member.checked = false;
	}
	find("playlistBanner").click();
	requireState(
		visible("preview") && (find("preview") as HTMLCanvasElement).height === 180,
		"Playlist banner preview",
	);
	find("cancel").click();
	find("cancelPlaylist").click();
	find("contourTab").click();
	const ids = Array.from(document.querySelectorAll("[id]"), (el) => el.id);
	requireState(new Set(ids).size === ids.length, "Duplicate IDs");
	const master = find("gain").textContent;
	const eqGain = find("eqGain") as HTMLInputElement;
	eqGain.value = "40";
	eqGain.dispatchEvent(new Event("input"));
	requireState(
		find("gain").textContent === master &&
			find("dbValue").textContent === "4.0 dB" &&
			visible("saveEq"),
		"Independent EQ gain",
	);
	find("flat").click();
	const eqResponse = await window.__TAURI__.core.invoke<number[]>("contour", {
		bands: Array.from({ length: 7 }, () => [1000, 180, 90, 1]),
	});
	requireState(
		eqResponse.length === 181 && eqResponse.every((v) => v === 0),
		"Flat EQ",
	);
	await window.__TAURI__.core.invoke("timegrid", {
		steps: Array.from({ length: 16 }, () => [0, 0, 1000, 1000]),
		settings: [1200, 0, 4, 0],
	});

	requireState(
		visible("curve") && find("nodes").childElementCount === 7,
		"Contour",
	);
	find("timegridTab").click();
	requireState(
		visible("sequence") && find("steps").childElementCount === 16,
		"Timegrid",
	);
	const tool = find("toolPanel");
	requireState(
		tool.getBoundingClientRect().bottom <= innerHeight + 1 &&
			tool.scrollWidth <= tool.clientWidth + 1,
		"Timegrid layout",
	);
	find("tempoTab").click();
	requireState(
		visible("clickVolume") &&
			visible("pickSound") &&
			visible("clearSound") &&
			visible("sampleGain") &&
			visible("pulseRate") &&
			visible("samplePitch") &&
			visible("saveBpm") &&
			visible("songKey") &&
			visible("bpm") &&
			visible("clickOn") &&
			visible("detect"),
		"Tempo panel",
	);
	find("rackTab").click();
	requireState(
		visible("pad") && find("chain").querySelectorAll("input").length === 9,
		"Audio rack missing",
	);
	requireState(
		!!find("direction").querySelector("option[value=shuffle]"),
		"Shuffle missing",
	);
	find("visualTab").click();
	await window.__TAURI__.core.invoke("set_fx", { data: Array(36).fill(0) });
	requireState(
		Array.isArray(
			await window.__TAURI__.core.invoke("presets", { name: null, data: null }),
		),
		"Preset list unavailable",
	);
	find("openAbout").click();
	const about = find("about");
	requireState(
		visible("about") &&
			["Refeos20", "Codex", "Version 1.0"].every((name) =>
				about.textContent?.includes(name),
			),
		"About credits",
	);
	find("closeAbout").click();
	requireState(!visible("about"), "Close About");
	await find("openStats").onclick?.(new PointerEvent("click"));
	requireState(
		visible("stats") && find("ranking").childElementCount === expected,
		"Stats missing",
	);
	find("closeStats").click();
	find("visualTab").click();
	const { dragTarget } = await import("./panels.js");
	for (const path of ["example.GIF", "example.mp4"]) {
		const rect = find("tools").getBoundingClientRect();
		const point = {
			x: (rect.left + 10) * devicePixelRatio,
			y: (rect.top + 10) * devicePixelRatio,
		};
		dragTarget("enter", [path], point);
		dragTarget("over", [], point);
		requireState(
			visible("clipStage") &&
				getComputedStyle(find("clipStage")).outlineStyle === "dashed" &&
				getComputedStyle(find("list")).outlineStyle !== "dashed",
			"Clip target",
		);
		dragTarget("leave");
		requireState(visible("visual") && !visible("clipStage"), "Restore panel");
	}
	dragTarget("enter", ["local.mp4"], { x: 100, y: 140 });
	requireState(document.body.classList.contains("drag"), "Extract video audio");
	dragTarget("leave");
	dragTarget("enter", ["song.mp3"]);
	requireState(
		getComputedStyle(find("list")).outlineStyle === "dashed",
		"Audio target",
	);
	dragTarget("leave");
	requireState(
		!document.getElementById("importTab") &&
			!document.getElementById("localImport") &&
			visible("add"),
		"Main import only",
	);
	find("duckTab").click();
	requireState(
		visible("duckAmount") &&
			visible("runningApps") &&
			!(find("duckOn") as HTMLInputElement).checked,
		"Auto volume",
	);
	find("infoTab").click();
	requireState(
		visible("readTags") && visible("infoUrl") && visible("lookupInfo"),
		"Song info",
	);
	find("lyricsTab").click();
	requireState(
		visible("lyricEdit") && visible("lyricState") && visible("lyricFit"),
		"Lyrics controls",
	);
	find("lyricExpand").click();
	requireState(
		find("lyrics").matches(":popover-open") &&
			find("lyrics").clientWidth > find("toolPanel").clientWidth,
		"Expanded lyrics",
	);
	const { presentLyrics, lyricsPosition } = await import("./lyrics.js");
	presentLyrics([
		["First", "Sample line", 0],
		["Second", "More text", 3000],
	]);
	lyricsPosition(3.2);
	requireState(
		find("verses").lastElementChild?.classList.contains("singing") === true,
		"Timed lyric highlight",
	);
	lyricsPosition(0.5);
	requireState(
		find("verses").firstElementChild?.classList.contains("singing") === true,
		"Lyric rewind",
	);
	find("lyricEdit").click();
	requireState(
		visible("blocks") &&
			!visible("readTools") &&
			find("blocks").querySelectorAll(".cue").length === 2,
		"Timed editor",
	);
	find("lyricEdit").click();
	presentLyrics([["Test", "A short line\n".repeat(36), null]]);
	requireState(
		find("reader").scrollHeight <= find("reader").clientHeight + 1,
		"Fit long lyric block",
	);
	find("lyricExpand").click();
	requireState(
		getComputedStyle(find("bpm")).textAlign === "center",
		"Centered BPM",
	);
	find("clipTab").click();
	requireState(visible("clipStage") && visible("pickClip"), "Loops panel");
	requireState(
		visible("savedClips") && visible("clipSpeed") && visible("beatGif"),
		"Gallery controls",
	);
	const gifBytes = await inspectConversion();
	find("hideGallery").click();
	await new Promise(requestAnimationFrame);
	const bounds = find("toolPanel").getBoundingClientRect();
	requireState(
		visible("showGallery") &&
			!visible("pickClip") &&
			bounds.width > 0 &&
			Math.abs(bounds.width - (bounds.height * 16) / 9) < 2,
		`Gallery fit ${bounds.width} by ${bounds.height}`,
	);
	find("showGallery").click();
	requireState(visible("pickClip"), "Gallery restore");
	find("visualTab").click();
	return {
		moving,
		gifBytes,
		repeat: true,
		cover: expected > 0,
		visual: true,
		speed: true,
		studio: true,
		tempo: true,
		contour: true,
		timegrid: true,
		contextMenu: false,
		art: art.naturalWidth,
		hue: true,
		playlist: true,
	};
}

// Short, silent test frames exercise the actual WebView decoder, worker,
// GIF decoder and binary IPC. Smoke-mode storage uses an in-memory database.
async function inspectConversion() {
	const { convertVideo, display, showClip } = await import("./clip.js");
	const canvas = document.createElement("canvas");
	canvas.width = 160;
	canvas.height = 90;
	const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
	const encoded = await convertVideo(await fixture(canvas, ctx), () => {});
	await window.__TAURI__.core.invoke("store_clip", encoded);
	const url = URL.createObjectURL(
		new Blob([encoded.slice().buffer], { type: "image/gif" }),
	);
	try {
		const image = new Image();
		image.src = url;
		await image.decode();
		canvas.width = 160;
		ctx.drawImage(image, 0, 0);
		if (
			image.naturalWidth !== 160 ||
			ctx.getImageData(150, 80, 1, 1).data[2] < 150
		)
			throw Error(
				`GIF pixels missing (${ctx.getImageData(150, 80, 1, 1).data}, ${encoded.byteLength} bytes)`,
			);
	} finally {
		URL.revokeObjectURL(url);
	}
	await display(encoded, false);
	showClip(true, true);
	return encoded.byteLength;
}
// Construct a short WebM from independent VP8 keyframes. This avoids
// timing-dependent empty or black frames from a live captureStream.
async function fixture(
	canvas: HTMLCanvasElement,
	ctx: CanvasRenderingContext2D,
) {
	const ascii = (text: string) => Array.from(new TextEncoder().encode(text));
	const element = (id: number[], bytes: number[]) => {
		if (bytes.length >= 16383) throw Error("Test video element too large");
		return [...id, 64 | (bytes.length >> 8), bytes.length & 255, ...bytes];
	};
	const header = element(
		[0x1a, 0x45, 0xdf, 0xa3],
		[
			...element([0x42, 0x86], [1]),
			...element([0x42, 0xf7], [1]),
			...element([0x42, 0xf2], [4]),
			...element([0x42, 0xf3], [8]),
			...element([0x42, 0x82], ascii("webm")),
			...element([0x42, 0x87], [2]),
			...element([0x42, 0x85], [2]),
		],
	);
	const info = element(
		[0x15, 0x49, 0xa9, 0x66],
		[
			...element([0x2a, 0xd7, 0xb1], [15, 66, 64]),
			...element([0x4d, 0x80], ascii("Vyra")),
			...element([0x57, 0x41], ascii("Vyra")),
			...element([0x44, 0x89], [0x44, 0x16, 0, 0]),
		],
	); // 600 ms
	const track = element(
		[0x16, 0x54, 0xae, 0x6b],
		element(
			[0xae],
			[
				...element([0xd7], [1]),
				...element([0x73, 0xc5], [1]),
				...element([0x83], [1]),
				...element([0x86], ascii("V_VP8")),
				...element(
					[0xe0],
					[...element([0xb0], [160]), ...element([0xba], [90])],
				),
			],
		),
	);
	const cluster = element([0xe7], [0]);
	for (let i = 0; i < 6; i++) {
		ctx.fillStyle = "#3010ff";
		ctx.fillRect(0, 0, 160, 90);
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(30 + 12 * i, 32, 14, 14);
		const blob = await new Promise<Blob>((resolve, reject) =>
			canvas.toBlob(
				(b) => (b ? resolve(b) : reject(Error("Fixture encoding failed"))),
				"image/webp",
				0.85,
			),
		);
		const data = new Uint8Array(await blob.arrayBuffer());
		const view = new DataView(data.buffer);
		let pos = 12;
		while (pos + 8 <= data.length && view.getUint32(pos) !== 0x56503820) {
			const bytes = view.getUint32(pos + 4, true);
			pos += 8 + bytes + (bytes % 2);
		}
		if (pos + 8 > data.length)
			throw Error(
				`Expected VP8 keyframe in ${blob.type} ${String.fromCharCode(...data.slice(12, 16))}`,
			);
		const length = view.getUint32(pos + 4, true);
		cluster.push(
			...element(
				[0xa3],
				[
					0x81,
					(i * 100) >> 8,
					(i * 100) & 255,
					128,
					...data.slice(pos + 8, pos + 8 + length),
				],
			),
		);
	}
	return new Blob(
		[
			new Uint8Array([
				...header,
				...element(
					[0x18, 0x53, 0x80, 0x67],
					[...info, ...track, ...element([0x1f, 0x43, 0xb6, 0x75], cluster)],
				),
			]),
		],
		{ type: "video/webm" },
	);
}
