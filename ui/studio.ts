const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const { invoke } = window.__TAURI__.core;
const effects = [
	["Distortion", "Drive", "Tone"],
	["Lo-fi", "Crush", "Downsample"],
	["Delay", "Time", "Feedback"],
	["Reverb", "Size", "Damping"],
	["Flanger", "Rate", "Depth"],
	["Phaser", "Rate", "Depth"],
	["Stereo Shaper", "Width", "Balance"],
	["Chorus", "Rate", "Depth"],
	["Transient Shaper", "Attack", "Sustain"],
];
export function studio(
	library: ReadonlyMap<number, { tags: { title: string; artist: string } }>,
) {
	const stats = get<HTMLDialogElement>("stats");
	get("closeStats").onclick = () => stats.close();
	get("openStats").onclick = async () => {
		const list = get("ranking");
		stats.showModal();
		list.textContent = "Loading…";
		try {
			const rows = await invoke<[number, number][]>("statistics");
			list.textContent = rows.length
				? ""
				: "Add songs to start tracking listens.";
			for (const [id, count] of rows) {
				const tags = library.get(id)?.tags;
				const row = document.createElement("div");
				const label = document.createElement("span");
				label.textContent = [tags?.title || "Untitled", tags?.artist]
					.filter(Boolean)
					.join(" · ");
				label.title = label.textContent;
				const value = document.createElement("b");
				value.textContent = count === 1 ? "1 listen" : `${count} listens`;
				if (count && count === rows[0][1]) {
					row.className = "favorite";
					value.textContent = `★ ${value.textContent}`;
				}
				row.append(label, value);
				list.append(row);
			}
		} catch (error) {
			list.textContent = String(error);
		}
	};
	let data = effects.flatMap((_, i) => [
		0,
		i === 6 ? 75 : i === 8 ? 70 : i === 2 ? 30 : 40,
		i === 6 || i === 8 ? 50 : 55,
		i === 2 || i === 3 ? 30 : 50,
	]);
	let selected = 0,
		bypassed = false;
	const pad = get("pad"),
		notice = get("fxNotice"),
		dry = get("dry");
	const bank = get<HTMLSelectElement>("bank"),
		patch = get<HTMLInputElement>("patch"),
		erase = get<HTMLButtonElement>("erase");
	const keys = ["X", "Y", "Mix"];
	const inputs = keys.map((k) => get<HTMLInputElement>(`fx${k}`));
	const tiles = effects.map(([title], i) => {
		const tile = document.createElement("div");
		const on = document.createElement("input");
		on.type = "checkbox";
		on.setAttribute("aria-label", `Enable ${title}`);
		const edit = document.createElement("button");
		edit.type = "button";
		edit.textContent = title;
		edit.onclick = () => {
			selected = i;
			render();
		};
		on.onchange = () => {
			data[4 * i] = Number(on.checked);
			selected = i;
			bypassed = false;
			change();
		};
		tile.append(on, edit);
		get("chain").append(tile);
		return { on, edit };
	});
	function render() {
		dry.setAttribute("aria-pressed", String(bypassed));
		dry.textContent = bypassed ? "Resume FX" : "Bypass";
		tiles.forEach(({ on, edit }, i) => {
			on.checked = !!data[4 * i];
			edit.setAttribute("aria-pressed", String(selected === i));
		});
		const labels = [...effects[selected].slice(1), "Mix"];
		inputs.forEach((input, i) => {
			const v = data[4 * selected + i + 1];
			input.value = String(v);
			get(`out${keys[i]}`).textContent = `${v}%`;
			get(`text${keys[i]}`).textContent = labels[i];
		});
		pad.style.setProperty("--x", `${inputs[0].value}%`);
		pad.style.setProperty("--y", `${100 - Number(inputs[1].value)}%`);
		pad.title = effects[selected].join(" · ");
	}
	let pending = false,
		dirty = false;
	async function send() {
		dirty = true;
		if (pending) return;
		pending = true;
		try {
			while (dirty) {
				dirty = false;
				await invoke("set_fx", {
					data: bypassed ? data.map(() => 0) : data.slice(),
				});
			}
		} catch (error) {
			notice.textContent = String(error);
		} finally {
			pending = false;
		}
	}
	function change() {
		bank.value = "";
		erase.disabled = true;
		notice.textContent = "";
		render();
		void send();
	}
	dry.onclick = () => {
		bypassed = !bypassed;
		render();
		void send();
	};
	inputs.forEach((input, i) => {
		input.oninput = () => {
			data[selected * 4 + i + 1] = Number(input.value);
			change();
		};
	});
	function move(e: PointerEvent) {
		const r = pad.getBoundingClientRect();
		const percent = (n: number) =>
			Math.round(Math.max(0, Math.min(1, n)) * 100);
		data[4 * selected + 1] = percent((e.clientX - r.left) / r.width);
		data[4 * selected + 2] = percent((r.bottom - e.clientY) / r.height);
		change();
	}
	pad.onpointerdown = (e) => {
		if (e.button === 0) {
			pad.setPointerCapture(e.pointerId);
			move(e);
		}
	};
	pad.onpointermove = (e) => {
		if (pad.hasPointerCapture(e.pointerId)) move(e);
	};
	let presets = new Map<string, number[]>();
	async function sync(name: string | null, values: number[] | null) {
		try {
			const rows = await invoke<[string, number[]][]>("presets", {
				name,
				data: values,
			});
			presets = new Map(rows);
			bank.replaceChildren(
				new Option("Load preset…", ""),
				...rows.map(([n]) => new Option(n, n)),
			);
			bank.value = values && name ? name : "";
			erase.disabled = !bank.value;
			if (name) {
				notice.textContent = values ? "Preset saved" : "Preset deleted";
				patch.value = bank.value;
			}
		} catch (error) {
			notice.textContent = String(error);
		}
	}
	bank.onchange = () => {
		notice.textContent = "";
		patch.value = bank.value;
		erase.disabled = !bank.value;
		const values = presets.get(bank.value);
		if (values) {
			data = values.slice();
			bypassed = false;
			selected = Math.max(
				0,
				effects.findIndex((_, i) => data[4 * i] === 1),
			);
			render();
			void send();
		}
	};
	get("store").onclick = () => {
		void sync(patch.value.trim(), data.slice());
	};
	erase.onclick = () => {
		if (!bank.value) return;
		const prompt = `Click Delete again to remove “${bank.value}”`;
		if (notice.textContent === prompt) void sync(bank.value, null);
		else notice.textContent = prompt;
	};
	render();
	void sync(null, null);
}
