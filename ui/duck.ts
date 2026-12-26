type App = { name: string; path: string; icon: string };
type Rule = App & { amount: number };
const { invoke } = window.__TAURI__.core;
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const input = (id: string) => get<HTMLInputElement>(id);
const note = get("duckNote"),
	list = get("duckRules"),
	choices = get("duckChoices");
const rules: Rule[] = JSON.parse(localStorage.getItem("duckRules") ?? "[]");
function error(e: unknown) {
	note.textContent = String(e);
}
function send() {
	invoke("app_rules", { rules: rules.map((r) => [r.path, r.amount]) }).catch(
		error,
	);
	try {
		localStorage.setItem("duckRules", JSON.stringify(rules));
	} catch {
		error("Could not save icons. Remove a rule and try again.");
	}
}
function button(text: string, click: () => void) {
	const b = document.createElement("button");
	b.type = "button";
	b.textContent = text;
	b.onclick = click;
	return b;
}
function row(app: App) {
	const line = document.createElement("div"),
		name = document.createElement("strong"),
		path = document.createElement("small"),
		label = document.createElement("div");
	line.className = "appLine";
	name.textContent = app.name;
	path.textContent = app.path;
	path.title = app.path;
	label.append(name, path);
	if (app.icon) {
		const icon = new Image();
		icon.src = `data:image/png;base64,${app.icon}`;
		icon.alt = "";
		line.append(icon);
	}
	line.append(label);
	return line;
}
function draw() {
	list.replaceChildren();
	for (const rule of rules) {
		const line = row(rule),
			field = document.createElement("input"),
			unit = document.createElement("span");
		field.type = "number";
		field.min = "0";
		field.max = "100";
		field.value = String(rule.amount);
		field.setAttribute("aria-label", `Percent quieter for ${rule.name}`);
		field.onchange = () => {
			rule.amount = Math.min(
				100,
				Math.max(0, Math.round(field.valueAsNumber) || 0),
			);
			field.value = String(rule.amount);
			send();
		};
		unit.textContent = "%";
		const remove = button("×", () => {
			rules.splice(rules.indexOf(rule), 1);
			draw();
			send();
		});
		remove.title = "Remove rule";
		line.append(field, unit, remove);
		list.append(line);
	}
}
function add(app: App) {
	if (!rules.some((r) => r.path.toLowerCase() === app.path.toLowerCase())) {
		rules.push({ ...app, amount: 50 });
		draw();
		send();
	}
	choices.replaceChildren();
	note.textContent = "";
}
async function apps(pick: boolean) {
	choices.replaceChildren();
	note.textContent = "Loading apps…";
	try {
		const values = await invoke<App[]>("applications", { pick });
		note.textContent = "";
		if (pick) {
			if (values[0]) add(values[0]);
			return;
		}
		if (!values.length)
			note.textContent = "No visible apps. Browse for an executable.";
		for (const app of values) {
			const line = row(app);
			line.append(button("Add", () => add(app)));
			choices.append(line);
		}
	} catch (e) {
		error(e);
	}
}
get("runningApps").onclick = () => {
	if (choices.childElementCount) choices.replaceChildren();
	else void apps(false);
};
get("browseApps").onclick = () => void apps(true);
draw();
if (rules.length) send();
const devices = get<HTMLSelectElement>("duckDevice"),
	enabled = input("duckOn"),
	amount = input("duckAmount"),
	sensitivity = input("duckSensitivity");
async function inputs() {
	if (enabled.checked) return;
	try {
		const names = await invoke<string[]>("microphones");
		devices.replaceChildren(...names.map((name) => new Option(name, name)));
		const last = localStorage.getItem("duckDevice");
		if (last && names.includes(last)) devices.value = last;
		enabled.disabled = !names.length;
		note.textContent = names.length ? "" : "No microphone detected.";
	} catch (e) {
		error(e);
	}
}
get("findMics").onclick = () => void inputs();
function labels() {
	get("thresholdValue").textContent = `−${sensitivity.value} dB`;
}
for (const slider of [amount, sensitivity]) {
	slider.value = localStorage.getItem(slider.id) ?? slider.value;
	slider.oninput = labels;
	slider.onchange = () => {
		slider.value = String(
			Math.max(
				Number(slider.min),
				Math.min(Number(slider.max), Math.round(slider.valueAsNumber) || 0),
			),
		);
		localStorage.setItem(slider.id, slider.value);
		if (enabled.checked) void mic(false);
	};
}
labels();
async function mic(restart: boolean) {
	enabled.disabled = true;
	devices.disabled = enabled.checked;
	get<HTMLButtonElement>("findMics").disabled = enabled.checked;
	try {
		await invoke("mic_rule", {
			name: enabled.checked ? devices.value : null,
			amount: amount.valueAsNumber,
			threshold: sensitivity.valueAsNumber,
			restart,
		});
		localStorage.setItem("duckDevice", devices.value);
		note.textContent = "";
	} catch (e) {
		error(e);
		enabled.checked =
			devices.disabled =
			get<HTMLButtonElement>("findMics").disabled =
				false;
	} finally {
		enabled.disabled = false;
	}
}
enabled.onchange = () => void mic(true);
let timer: number | undefined;
export function duckPanel(open: boolean) {
	clearInterval(timer);
	if (!open) return;
	if (!devices.options.length) void inputs();
	timer = window.setInterval(async () => {
		if (document.hidden) return;
		try {
			const [app, mic, failed] =
				await invoke<[number, number, boolean]>("reductions");
			get("duckStatus").textContent = failed
				? "Monitor unavailable. Check your rules or input."
				: app || mic
					? `${Math.max(app, mic)}% quieter · ${mic >= app ? "Microphone" : "App"}`
					: "Normal volume";
		} catch (e) {
			error(e);
		}
	}, 450);
}
