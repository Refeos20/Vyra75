export function time(seconds: number) {
	return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
export function bounds(
	width: number,
	height: number,
	zoom: number,
	x: number,
	y: number,
) {
	const scale = (512 * zoom) / Math.min(width, height);
	const w = width * scale,
		h = height * scale;
	return {
		w,
		h,
		x: Math.min(0, Math.max(512 - w, x)),
		y: Math.min(0, Math.max(512 - h, y)),
	};
}
