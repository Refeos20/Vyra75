import { chooseCover } from "./crop.js";

const { invoke } = window.__TAURI__.core;
const urls = new WeakMap<HTMLElement, string>();
function release(node: HTMLElement) {
	const url = urls.get(node);
	if (url) URL.revokeObjectURL(url);
	urls.delete(node);
	node.style.removeProperty("--photo");
	node.classList.remove("withBanner");
}
function paint(node: HTMLElement, bytes: ArrayBuffer) {
	release(node);
	const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
	urls.set(node, url);
	node.style.setProperty("--photo", `url("${url}")`);
	node.classList.add("withBanner");
}
const observer = new IntersectionObserver((entries) => {
	for (const entry of entries) {
		const node = entry.target as HTMLElement;
		const key = node.dataset.banner;
		if (!entry.isIntersecting || !key) {
			release(node);
			continue;
		}
		const [kind, id] = key.split("/");
		invoke<ArrayBuffer>("banner", {
			playlist: kind === "playlist",
			id: Number(id),
		})
			.then((data) => {
				if (
					node.isConnected &&
					node.dataset.banner === key &&
					node.getClientRects().length
				)
					paint(node, data);
			})
			.catch(console.error);
	}
});
export function bindBanner(
	node: HTMLElement,
	kind: string,
	id: number,
	exists: boolean,
) {
	observer.unobserve(node);
	release(node);
	delete node.dataset.banner;
	if (!exists) return;
	node.dataset.banner = `${kind}/${id}`;
	observer.observe(node);
}
export function bannerPicker(kind: "playlist" | "song") {
	const preview = document.getElementById(`${kind}Preview`) as HTMLElement;
	const button = document.getElementById(`${kind}Banner`) as HTMLButtonElement;
	let draft: number[] | undefined;
	button.onclick = async () => {
		const data = await chooseCover(
			preview.textContent || "Banner",
			true,
			kind === "playlist" ? 6 : 9,
		);
		if (data === undefined) return;
		draft = data ?? [];
		bindBanner(preview, kind, 0, false);
		if (data) paint(preview, new Uint8Array(data).buffer);
	};
	return {
		open(id: number, name: string, exists: boolean) {
			draft = undefined;
			preview.textContent = name;
			bindBanner(preview, kind, id, exists);
		},
		value: () => draft,
	};
}
