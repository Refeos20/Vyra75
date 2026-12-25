import { bounds } from "./main.js";

const get = <T extends HTMLElement>(id: string) =>
	document.getElementById(id) as T;
const dialog = get<HTMLDialogElement>("crop"),
	canvas = get<HTMLCanvasElement>("preview"),
	zoom = get<HTMLInputElement>("zoom"),
	file = get<HTMLInputElement>("file"),
	use = get<HTMLButtonElement>("use");
const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
let bitmap: ImageBitmap | undefined,
	x = 0,
	y = 0,
	request = 0;
function draw() {
	ctx.fillStyle = getComputedStyle(dialog).backgroundColor;
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	if (!bitmap) {
		ctx.fillStyle = "#bbb";
		ctx.font = "bold 130px Segoe UI";
		ctx.textAlign = "center";
		ctx.fillText("?", canvas.width / 2, canvas.height / 2 + 44);
		return;
	}
	const box = bounds(
		bitmap.width,
		bitmap.height,
		zoom.valueAsNumber,
		x,
		y,
		canvas.width,
		canvas.height,
	);
	x = box.x;
	y = box.y;
	ctx.drawImage(bitmap, x, y, box.w, box.h);
}
let px = 0,
	py = 0;
canvas.onpointerdown = (e) => {
	canvas.setPointerCapture(e.pointerId);
	px = e.clientX;
	py = e.clientY;
};
canvas.onpointermove = (e) => {
	if (!bitmap || !canvas.hasPointerCapture(e.pointerId)) return;
	const scale = canvas.width / canvas.clientWidth;
	x += (e.clientX - px) * scale;
	y += (e.clientY - py) * scale;
	px = e.clientX;
	py = e.clientY;
	draw();
};
let previous = 1;
zoom.oninput = () => {
	const ratio = zoom.valueAsNumber / previous;
	x = canvas.width / 2 + (x - canvas.width / 2) * ratio;
	y = canvas.height / 2 + (y - canvas.height / 2) * ratio;
	previous = zoom.valueAsNumber;
	draw();
};
get("image").onclick = () => file.click();
file.onchange = () => {
	const image = file.files?.[0];
	if (image) loadImage(Promise.resolve(image));
	file.value = "";
};
export function dropCover(paths: string[]) {
	if (paths.length !== 1) {
		get("problem").textContent = "Drop one image at a time";
		return;
	}
	loadImage(
		window.__TAURI__.core
			.invoke<ArrayBuffer>("dropped_cover", { path: paths[0] })
			.then((bytes) => new Blob([bytes])),
	);
}
async function loadImage(source: Promise<Blob>) {
	const token = ++request;
	try {
		const choice = await source;
		if (token !== request) return;
		if (choice.size > 20 * 1024 * 1024)
			throw Error("Choose an image under 20 MB");
		const next = await createImageBitmap(choice);
		if (token !== request) {
			next.close();
			return;
		}
		bitmap?.close();
		bitmap = next;
		previous = 1;
		zoom.value = "1";
		zoom.disabled = false;
		use.disabled = false;
		const scale = Math.max(
			canvas.width / next.width,
			canvas.height / next.height,
		);
		x = (canvas.width - next.width * scale) / 2;
		y = (canvas.height - next.height * scale) / 2;
		get("problem").textContent = "Drag to reposition";
		draw();
	} catch (e) {
		if (token === request) get("problem").textContent = String(e);
	}
}
get("cancel").onclick = () => dialog.close("");
get("skip").onclick = () => dialog.close("skip");
use.onclick = () => dialog.close("use");
export function chooseCover(
	name: string,
	editing = false,
	aspect = 1,
	embedded?: ArrayBuffer,
) {
	canvas.width = aspect === 1 ? 512 : 1080;
	canvas.height = canvas.width / aspect;
	dialog.classList.toggle("wide", aspect !== 1);
	get("cropTitle").textContent = aspect === 1 ? "Cover art" : "Banner";
	use.textContent = aspect === 1 ? "Use cover" : "Use banner";
	get("skip").textContent =
		aspect !== 1 ? "Remove banner" : editing ? "Remove cover" : "Skip cover";
	get("filename").textContent = name;
	get("problem").textContent = "";
	file.value = "";
	zoom.value = "1";
	zoom.disabled = true;
	use.disabled = true;
	dialog.returnValue = "";
	draw();
	return new Promise<number[] | null | undefined>((resolve) => {
		dialog.onclose = () => {
			request++;
			bitmap?.close();
			bitmap = undefined;
			if (dialog.returnValue === "use") {
				const encoded = canvas.toDataURL("image/jpeg", 0.88).split(",")[1];
				resolve(Array.from(atob(encoded), (c) => c.charCodeAt(0)));
			} else resolve(dialog.returnValue === "skip" ? null : undefined);
		};
		dialog.showModal();
		if (embedded?.byteLength)
			void loadImage(Promise.resolve(new Blob([embedded])));
	});
}
