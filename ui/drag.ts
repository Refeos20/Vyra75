import { saveOrder, scope, visibleIds } from "./playlists.js";

let saving = false,
	settling = false;
const reduced = () =>
	document.documentElement.classList.contains("no-motion") ||
	matchMedia("(prefers-reduced-motion: reduce)").matches;
const clamp = (v: number, lo: number, hi: number) =>
	Math.min(hi, Math.max(lo, v));

export function grip(
	id: number,
	row: HTMLElement,
	changed: (scopeId: number, ids: number[]) => void,
	report: (error: unknown) => void,
) {
	const handle = document.createElement("button");
	handle.className = "grip";
	handle.type = "button";
	handle.textContent = "⠿";
	handle.title = "Drag anywhere on the song, or use ↑ and ↓ here";
	handle.setAttribute("aria-label", "Move song up or down");
	const list = document.getElementById("list") as HTMLElement;

	async function commit(ids: number[], from: number, to: number) {
		if (from === to || saving) return;
		const key = scope();
		ids.splice(from, 1);
		ids.splice(to, 0, id);
		saving = true;
		try {
			await saveOrder(ids);
			changed(key, ids);
		} catch (e) {
			report(e);
		} finally {
			saving = false;
		}
	}
	handle.onkeydown = (e) => {
		if (
			list.classList.contains("filtering") ||
			saving ||
			settling ||
			!["ArrowUp", "ArrowDown"].includes(e.key)
		)
			return;
		e.preventDefault();
		const ids = visibleIds(),
			index = ids.indexOf(id);
		const to = clamp(index + (e.key === "ArrowUp" ? -1 : 1), 0, ids.length - 1);
		commit(ids, index, to).then(() => handle.focus());
	};
	row.ondragstart = (e) => e.preventDefault();
	row.onpointerdown = (e) => {
		if (
			list.classList.contains("tiles") ||
			list.classList.contains("filtering") ||
			(e.target as Element).closest(".cover")
		)
			return;
		if (saving || settling || !e.isPrimary || e.button !== 0) return;
		const button = (e.target as Element).closest("button");
		if (button && button !== handle && !button.classList.contains("song"))
			return;
		const start = e.clientY;
		const scroll = list.scrollTop;
		let y = start,
			frame = 0,
			from = 0,
			to = 0,
			step = 0,
			offset = 0;
		let ids: number[] = [];
		let moving = false;
		const displaced = new Set<HTMLElement>();
		function shift(target: number) {
			if (target === to) return;
			for (const item of displaced) item.style.removeProperty("transform");
			displaced.clear();
			to = target;
			for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
				if (i === from) continue;
				const item = document.getElementById(`row${ids[i]}`);
				if (!item) continue;
				item.style.transform = `translateY(${to > from ? -step : step}px)`;
				displaced.add(item);
			}
		}
		function paint() {
			frame = 0;
			const bounds = list.getBoundingClientRect();
			const before = list.scrollTop;
			const edge =
				clamp(y - bounds.bottom + 34, 0, 34) -
				clamp(bounds.top + 34 - y, 0, 34);
			if (edge) list.scrollTop += edge * 0.25;
			const delta = clamp(
				y - start + list.scrollTop - scroll,
				-from * step,
				(ids.length - 1 - from) * step,
			);
			const distance = delta - offset;
			offset +=
				reduced() || Math.abs(distance) < 0.4 ? distance : distance * 0.52;
			row.style.transform = `translate3d(0,${offset}px,0)`;
			shift(from + Math.round(delta / step));
			if (
				!frame &&
				(Math.abs(offset - delta) > 0.1 || list.scrollTop !== before)
			)
				frame = requestAnimationFrame(paint);
		}
		function move(event: PointerEvent) {
			if (event.pointerId !== e.pointerId) return;
			y = event.clientY;
			if (!moving) {
				if (Math.abs(y - start) < 6) return;
				ids = visibleIds();
				from = to = ids.indexOf(id);
				if (from < 0 || ids.length < 2) return;
				moving = true;
				step = row.getBoundingClientRect().height;
				list.setPointerCapture(e.pointerId);
				list.classList.add("sorting");
				row.classList.add("moving");
			}
			if (!frame) frame = requestAnimationFrame(paint);
		}
		function preventClick(event: MouseEvent) {
			event.preventDefault();
			event.stopImmediatePropagation();
		}
		function finish(event: PointerEvent) {
			if (event.pointerId !== e.pointerId) return;
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", finish);
			window.removeEventListener("pointercancel", finish);
			if (!moving) return;
			cancelAnimationFrame(frame);
			window.addEventListener("click", preventClick, true);
			setTimeout(
				() => window.removeEventListener("click", preventClick, true),
				0,
			);
			if (event.type === "pointercancel" || ids.join() !== visibleIds().join())
				to = from;
			else
				to = clamp(
					from +
						Math.round(
							(event.clientY - start + list.scrollTop - scroll) / step,
						),
					0,
					ids.length - 1,
				);
			const end = (to - from) * step;
			const landing = reduced()
				? null
				: row.animate(
						[
							{ transform: `translateY(${offset}px)` },
							{ transform: `translateY(${end}px)` },
						],
						{ duration: 120, easing: "ease-out", fill: "forwards" },
					);
			settling = true;
			Promise.resolve(landing?.finished)
				.catch(() => {})
				.then(() => commit(ids, from, to))
				.finally(() => {
					settling = false;
					landing?.cancel();
					list.classList.remove("sorting");
					row.classList.remove("moving");
					row.style.removeProperty("transform");
					for (const item of displaced) item.style.removeProperty("transform");
				});
		}
		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", finish);
		window.addEventListener("pointercancel", finish);
	};
	return handle;
}
