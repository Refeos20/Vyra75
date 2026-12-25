import { saveOrder, scope, visibleIds } from "./playlists.js";

let saving = false;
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
	handle.title = "Drag to reorder or use ↑ and ↓";
	handle.setAttribute("aria-label", "Move song up or down");
	const list = document.getElementById("list") as HTMLElement;
	let dragging = false,
		frame = 0,
		y = 0;
	const order = () =>
		Array.from(list.querySelectorAll<HTMLElement>(".row:not([hidden])"), (el) =>
			Number(el.dataset.id),
		);
	const commit = async (ids: number[]) => {
		if (ids.join() === visibleIds().join()) return;
		const key = scope();
		saving = true;
		try {
			await saveOrder(ids);
			changed(key, ids);
		} catch (e) {
			for (const n of visibleIds())
				list.append(document.getElementById(`row${n}`) as HTMLElement);
			report(e);
		} finally {
			saving = false;
		}
	};
	handle.onkeydown = (e) => {
		if (saving || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
		e.preventDefault();
		const ids = visibleIds(),
			index = ids.indexOf(id),
			to = index + (e.key === "ArrowUp" ? -1 : 1);
		if (to < 0 || to >= ids.length) return;
		ids.splice(index, 1);
		ids.splice(to, 0, id);
		commit(ids).then(() => handle.focus());
	};
	function move() {
		const bounds = list.getBoundingClientRect();
		if (y < bounds.top + 28) list.scrollTop -= 8;
		else if (y > bounds.bottom - 28) list.scrollTop += 8;
		const target = document
			.elementFromPoint(
				bounds.left + bounds.width / 2,
				Math.max(bounds.top + 9, Math.min(bounds.bottom - 9, y)),
			)
			?.closest(".row");
		if (target && target !== row && target.parentElement === list) {
			const box = target.getBoundingClientRect();
			if (y < box.top + box.height / 2) target.before(row);
			else target.after(row);
		}
		frame = requestAnimationFrame(move);
	}
	handle.onpointerdown = (e) => {
		if (e.button !== 0 || saving) return;
		e.preventDefault();
		y = e.clientY;
		dragging = true;
		// Capture on the stationary container while rows move.
		list.setPointerCapture(e.pointerId);
		row.classList.add("moving");
		list.onpointermove = (event) => {
			y = event.clientY;
		};
		list.onlostpointercapture = () => {
			if (!dragging) return;
			dragging = false;
			cancelAnimationFrame(frame);
			row.classList.remove("moving");
			list.onpointermove = null;
			list.onlostpointercapture = null;
			commit(order());
		};
		frame = requestAnimationFrame(move);
	};
	return handle;
}
