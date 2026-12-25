const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const select = (id: string) => get<HTMLSelectElement>(id);
const { invoke } = window.__TAURI__.core;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
function point(canvas: HTMLCanvasElement, e: PointerEvent) {
	const r = canvas.getBoundingClientRect();
	return [
		clamp((e.clientX - r.left) / r.width),
		clamp((e.clientY - r.top) / r.height),
	];
}
function line(
	ctx: CanvasRenderingContext2D,
	x: number,
	y: number,
	x2: number,
	y2: number,
	color: string,
	width = 1,
) {
	ctx.beginPath();
	ctx.strokeStyle = color;
	ctx.lineWidth = width;
	ctx.moveTo(x, y);
	ctx.lineTo(x2, y2);
	ctx.stroke();
}
function buttons(id: string, n: number, pick: (i: number) => void) {
	return Array.from({ length: n }, (_, i) => {
		const b = document.createElement("button");
		b.type = "button";
		b.textContent = String(i + 1);
		b.onclick = () => pick(i);
		get(id).append(b);
		return b;
	});
}
const curve = get<HTMLCanvasElement>("curve");
const ctx = curve.getContext("2d") as CanvasRenderingContext2D;
const colors = [
	"#ff697d",
	"#ff9f5a",
	"#ffda63",
	"#83e67d",
	"#53d9e8",
	"#849aff",
	"#d890ff",
];
const initial = [55, 130, 320, 800, 2000, 5000, 12000].map((f, i) => [
	f,
	180,
	90,
	i === 0 ? 2 : i === 6 ? 3 : 1,
]);
let bands = initial.map((v) => v.slice()),
	chosen = 3;
const nodes = buttons("nodes", 7, (i) => {
	chosen = i;
	renderEq();
});
const shape = select("shape"),
	freq = input("freq"),
	gain = input("eqGain"),
	quality = input("quality");
const fx = (f: number) => Math.log10(f / 20) / 3;
const hz = (x: number) => Math.round(20 * 1000 ** x);
let response: number[] = [];
let spectrum: number[] = [];
function drawEq() {
	ctx.clearRect(0, 0, 720, 400);
	ctx.font = "20px system-ui";
	ctx.fillStyle = "#a3a6bf";
	for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
		const x = 720 * fx(f);
		line(ctx, x, 0, x, 400, "#ffffff19");
		ctx.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x - 14, 390);
	}
	for (let i = -12; i <= 12; i += 6) {
		const y = 200 - i * 10;
		line(ctx, 0, y, 720, y, i ? "#ffffff1c" : "#ffffff55", 2);
		ctx.fillText(i > 0 ? `+${i}` : String(i), 6, y - 5);
	}
	for (let i = 0; i < spectrum.length; i++) {
		const edge = (j: number) =>
			fx(
				23.44 *
					(1 + j + (640 * (Math.exp((j / 42) * 4) - 1)) / (Math.exp(4) - 1)),
			) * 720;
		const h = 65 * Math.log1p(400 * spectrum[i]);
		ctx.fillStyle = "#76aaff33";
		ctx.fillRect(edge(i), 400 - h, edge(i + 1) - edge(i) - 1, h);
	}
	ctx.beginPath();
	ctx.lineWidth = 4;
	ctx.strokeStyle = "#f1ecff";
	response.forEach((v, i) => {
		ctx.lineTo((720 * i) / (response.length - 1), 200 - 10 * v);
	});
	ctx.stroke();
	bands.forEach(([f, g, , type], i) => {
		const x = Math.max(17, Math.min(703, 720 * fx(f))),
			y = 380 - g;
		ctx.beginPath();
		ctx.arc(x, y, 16, 0, 2 * Math.PI);
		ctx.fillStyle = type ? colors[i] : "#51566a";
		ctx.fill();
		if (i === chosen) {
			ctx.strokeStyle = "white";
			ctx.lineWidth = 3;
			ctx.stroke();
		}
		ctx.fillStyle = "#111424";
		ctx.font = "bold 20px system-ui";
		ctx.fillText(String(i + 1), x - 6, y + 7);
	});
}
let eqPending = false;
function renderEq() {
	const [f, g, q, type] = bands[chosen];
	shape.selectedIndex = type;
	freq.value = String(1000 * fx(f));
	gain.value = String(g - 180);
	gain.disabled = type > 3;
	quality.value = String((1000 * Math.log(q / 15)) / Math.log(1600 / 15));
	get("hzValue").textContent = `${f} Hz`;
	get("dbValue").textContent =
		type > 3 ? "—" : `${((g - 180) / 10).toFixed(1)} dB`;
	get("qValue").textContent = (q / 100).toFixed(2);
	nodes.forEach((node, i) => {
		node.style.color = colors[i];
		node.setAttribute("aria-pressed", String(i === chosen));
	});
	drawEq();
	if (eqPending) return;
	eqPending = true;
	requestAnimationFrame(() => {
		eqPending = false;
		void invoke<number[]>("contour", {
			bands: input("eqOn").checked ? bands : initial.map(() => [0, 0, 0, 0]),
		})
			.then((values) => {
				response = values;
				drawEq();
			})
			.catch(console.error);
	});
}
freq.oninput = () => {
	bands[chosen][0] = hz(freq.valueAsNumber / 1000);
	renderEq();
};
quality.oninput = () => {
	bands[chosen][2] = Math.round(
		15 * (1600 / 15) ** (quality.valueAsNumber / 1000),
	);
	renderEq();
};
gain.oninput = () => {
	bands[chosen][1] = gain.valueAsNumber + 180;
	renderEq();
};
shape.onchange = () => {
	bands[chosen][3] = shape.selectedIndex;
	renderEq();
};
input("eqOn").onchange = renderEq;
get("flat").onclick = () => {
	bands = initial.map((v) => v.slice());
	renderEq();
};
get("zeroBand").onclick = () => {
	bands[chosen] = initial[chosen].slice();
	renderEq();
};
curve.onpointerdown = (e) => {
	const [x, y] = point(curve, e);
	let d = Infinity;
	bands.forEach(([f, g], i) => {
		const r = Math.hypot(x * 720 - fx(f) * 720, y * 400 - 380 + g);
		if (r < d) {
			chosen = i;
			d = r;
		}
	});
	curve.setPointerCapture(e.pointerId);
	renderEq();
};
curve.onpointermove = (e) => {
	if (!curve.hasPointerCapture(e.pointerId)) return;
	const [x, y] = point(curve, e);
	bands[chosen][0] = hz(x);
	if (!gain.disabled)
		bands[chosen][1] = Math.round(360 * clamp((380 - y * 400) / 360));
	renderEq();
};
curve.onwheel = (e) => {
	e.preventDefault();
	quality.value = String(quality.valueAsNumber - Math.sign(e.deltaY) * 32);
	quality.dispatchEvent(new Event("input"));
};
renderEq();
const seq = get<HTMLCanvasElement>("sequence"),
	gc = seq.getContext("2d") as CanvasRenderingContext2D;
const preset = select("pattern"),
	length = select("length"),
	mix = input("gridMix"),
	on = input("gridOn"),
	slots = select("slots");
const start = input("startPoint"),
	end = input("endPoint");
const blank = () => Array.from({ length: 16 }, () => [0, 0, 1000, 1000]);
let steps = blank(),
	lane = 0,
	step = 0,
	tempo = 120,
	offset = 0,
	position = 0;
const markers = buttons("steps", 16, (i) => {
	step = i;
	renderGrid();
});
function drawGrid() {
	gc.clearRect(0, 0, 720, 340);
	gc.fillStyle = "#ffffff12";
	gc.fillRect(step * 45, 0, 45, 340);
	for (let i = 1; i < 16; i++) {
		line(gc, i * 45, 0, i * 45, 340, i % 4 ? "#ffffff1c" : "#ffffff55");
		line(gc, 0, i * 21.25, 720, i * 21.25, i % 4 ? "#ffffff12" : "#ffffff36");
	}
	for (const k of [2 - lane, lane]) {
		const y = (v: number) => 10 + 320 * (k ? 1 - v / 1000 : v / 1000);
		const color = k ? "#77e4b7" : "#be9aff";
		gc.globalAlpha = k === lane ? 1 : 0.36;
		steps.forEach((v, i) => {
			const x = i * 45;
			if (i) line(gc, x, y(steps[i - 1][k + 1]), x, y(v[k]), color, 1);
			line(gc, x, y(v[k]), x + 45, y(v[k + 1]), color, 5);
			gc.fillStyle = color;
			gc.beginPath();
			gc.arc(x, y(v[k]), 4, 0, Math.PI * 2);
			gc.fill();
		});
	}
	gc.globalAlpha = 1;
	const phase = ((position - offset) * tempo) / 60 / Number(length.value);
	const x = (phase - Math.floor(phase)) * 720;
	line(gc, x, 0, x, 340, "white", 3);
}
const depth = input("timeDepth"),
	gate = input("gateDepth"),
	blend = input("softness");
depth.oninput = gate.oninput = blend.oninput = renderGrid;
get("joinGrid").onclick = () => {
	steps.forEach((v, i) => {
		if (i < 15) v[lane + 1] = steps[i + 1][lane];
	});
	editGrid();
};
let pending = false;
function renderGrid() {
	get("timeLane").setAttribute("aria-pressed", String(!lane));
	get("volLane").setAttribute("aria-pressed", String(!!lane));
	markers.forEach((b, i) => {
		b.setAttribute("aria-pressed", String(i === step));
	});
	start.value = String(steps[step][lane]);
	end.value = String(steps[step][lane + 1]);
	for (const [id, v] of [
		["startLabel", start],
		["endLabel", end],
	] as const) {
		get(id).textContent = lane
			? `${v.valueAsNumber / 10}%`
			: `${((v.valueAsNumber * Number(length.value)) / 1000).toFixed(2)} b`;
	}
	get("timePct").textContent = `${depth.value}%`;
	get("gatePct").textContent = `${gate.value}%`;
	get("blendLabel").textContent = `${blend.value} ms`;
	get("mixLabel").textContent = `${mix.value}%`;
	get("syncTempo").textContent = `${tempo} BPM`;
	drawGrid();
	if (pending) return;
	pending = true;
	requestAnimationFrame(() => {
		pending = false;
		void invoke("timegrid", {
			softness: blend.valueAsNumber,
			steps: steps.map((row) =>
				row.map((v, i) =>
					Math.round(
						i < 2
							? (v * depth.valueAsNumber) / 100
							: 1000 - ((1000 - v) * gate.valueAsNumber) / 100,
					),
				),
			),
			settings: [
				Math.round(tempo * 10),
				Math.round(offset * 1000),
				Number(length.value),
				on.checked ? mix.valueAsNumber : 0,
			],
		}).catch((e) => {
			get("gridTip").textContent = String(e);
		});
	});
}
function editGrid() {
	preset.selectedIndex = 0;
	renderGrid();
}
preset.onchange = () => {
	const p = preset.selectedIndex;
	if (!p) return;
	if (p === 1) steps = blank();
	lane = p >= 6 ? 2 : 0;
	steps.forEach((row, i) => {
		for (let j = 0; j < 2; j++) {
			const u = (i + j) / 16;
			if (p === 2) row[j] = Math.round(500 * u);
			if (p === 3) row[j] = 125 * ((i % 8) + j);
			if (p === 4) row[j] = Math.round((i % 4) * 62.5);
			if (p === 5) row[j] = Math.round(500 * u * u);
			if (p === 6) row[2 + j] = i % 2 ? 0 : 1000;
			if (p === 7) row[2 + j] = Math.round(1000 * Math.sqrt(((i % 4) + j) / 4));
		}
	});
	on.checked = p !== 1;
	renderGrid();
};
start.oninput = end.oninput = () => {
	steps[step][lane] = start.valueAsNumber;
	steps[step][lane + 1] = end.valueAsNumber;
	editGrid();
};
on.onchange = length.onchange = mix.oninput = renderGrid;
get("timeLane").onclick = () => {
	lane = 0;
	renderGrid();
};
get("volLane").onclick = () => {
	lane = 2;
	renderGrid();
};
get("clearLane").onclick = () => {
	for (const v of steps) v[lane] = v[lane + 1] = lane ? 1000 : 0;
	editGrid();
};
let previous = -1;
function paint(e: PointerEvent) {
	const [x, y] = point(seq, e);
	step = Math.min(15, Math.floor(x * 16));
	const level = clamp((340 * y - 10) / 320);
	const v = Math.round(
		1000 *
			(lane
				? 1 - level
				: input("snapGrid").checked
					? Math.round(level * 16) / 16
					: level),
	);
	const from = previous < 0 ? step : previous;
	for (let i = Math.min(from, step); i <= Math.max(from, step); i++) {
		const val =
			step === from
				? v
				: Math.round(
						steps[from][lane] +
							((v - steps[from][lane]) * (i - from)) / (step - from),
					);
		steps[i][lane] = steps[i][lane + 1] = val;
	}
	previous = step;
	editGrid();
}
seq.onpointerdown = (e) => {
	previous = -1;
	seq.setPointerCapture(e.pointerId);
	paint(e);
};
seq.onpointermove = (e) => {
	if (seq.hasPointerCapture(e.pointerId)) paint(e);
};
get("saveSlot").onclick = () => {
	localStorage.setItem(
		`timegrid-${slots.value}`,
		JSON.stringify([
			steps,
			length.value,
			mix.value,
			depth.value,
			gate.value,
			blend.value,
		]),
	);
	get("gridTip").textContent = `Saved to slot ${slots.value}`;
};
get("loadSlot").onclick = () => {
	const raw = localStorage.getItem(`timegrid-${slots.value}`);
	if (!raw) {
		get("gridTip").textContent =
			"Empty slot. Choose Save to store this pattern.";
		return;
	}
	[
		steps,
		length.value,
		mix.value,
		depth.value = "100",
		gate.value = "100",
		blend.value = "8",
	] = JSON.parse(raw);
	on.checked = true;
	get("gridTip").textContent = `Loaded slot ${slots.value}`;
	editGrid();
};
export function gridTempo(bpm: number, phase: number) {
	tempo = bpm;
	offset = phase;
	renderGrid();
}
export function progress(seconds: number) {
	position = seconds;
	if (!get("timegrid").hidden) drawGrid();
}
export function analyzer(values: number[]) {
	spectrum = values;
	drawEq();
}
renderGrid();

const eqBank = select("eqBank"),
	eqName = input("eqName");
const eqMessage = get("eqMessage");
const presets = new Map<string, number[][]>();
try {
	for (const [name, value] of JSON.parse(
		localStorage.getItem("contourPresets") ?? "[]",
	)) {
		if (
			typeof name === "string" &&
			Array.isArray(value) &&
			value.length === 7 &&
			value.every(
				(b) => Array.isArray(b) && b.length === 4 && b.every(Number.isFinite),
			)
		)
			presets.set(name, value);
	}
} catch {
	eqMessage.textContent = "Could not read saved presets.";
}
function refreshPresets(name = "") {
	eqBank.replaceChildren(
		new Option("Load preset…", ""),
		...Array.from(presets.keys())
			.sort()
			.map((n) => new Option(n, n)),
	);
	eqName.value = eqBank.value = name;
	get<HTMLButtonElement>("deleteEq").disabled = !name;
}
function persistEq(name: string, message: string) {
	try {
		localStorage.setItem("contourPresets", JSON.stringify(Array.from(presets)));
		refreshPresets(name);
		eqMessage.textContent = message;
	} catch {
		eqMessage.textContent = "Could not save your presets.";
	}
}
eqBank.onchange = () => {
	const value = presets.get(eqBank.value);
	refreshPresets(eqBank.value);
	eqMessage.textContent = "";
	if (value) {
		bands = value.map((b) => b.slice());
		input("eqOn").checked = true;
		renderEq();
	}
};
eqName.oninput = () => {
	eqMessage.textContent = "";
};
get("saveEq").onclick = () => {
	const name = eqName.value.trim();
	if (!name) {
		eqName.focus();
		eqMessage.textContent = "Name your preset first.";
		return;
	}
	if (
		presets.has(name) &&
		eqMessage.textContent !== "Save again to replace this preset."
	) {
		eqMessage.textContent = "Save again to replace this preset.";
		return;
	}
	presets.set(
		name,
		bands.map((b) => b.slice()),
	);
	persistEq(name, "Saved");
};
get("deleteEq").onclick = () => {
	if (!eqBank.value) return;
	if (eqMessage.textContent !== "Delete again to confirm.") {
		eqMessage.textContent = "Delete again to confirm.";
		return;
	}
	presets.delete(eqBank.value);
	persistEq("", "Deleted");
};
refreshPresets();
