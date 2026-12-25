export function time(seconds: number) {
	return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
export function bounds(
	width: number,
	height: number,
	zoom: number,
	x: number,
	y: number,
	targetW = 512,
	targetH = 512,
) {
	const scale = zoom * Math.max(targetW / width, targetH / height);
	const w = width * scale,
		h = height * scale;
	return {
		w,
		h,
		x: Math.min(0, Math.max(targetW - w, x)),
		y: Math.min(0, Math.max(targetH - h, y)),
	};
}

// Map the recent stereo envelope around its rolling average. Power changes
// the slope around that average, leaving the midpoint and silence fixed.
export function visualContrast(
	samples: Float32Array,
	power: number,
	output: Float32Array,
) {
	let sum = 0,
		squares = 0,
		count = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = Math.sqrt(samples[i]);
		output[i] = v;
		if (v < 0.003) continue;
		sum += v;
		squares += v * v;
		count++;
	}
	if (!count) {
		output.fill(0);
		return;
	}
	const mean = sum / count;
	const spread = Math.max(
		0.018,
		Math.sqrt(Math.max(0, squares / count - mean * mean)),
	);
	const slope =
		(0.045 + 2.35 * (Math.min(100, Math.max(0, power)) / 100) ** 2) / spread;
	for (let i = 0; i < output.length; i++) {
		const v = output[i];
		output[i] =
			v < 0.003
				? 0
				: Math.min(1, v * 10) * (0.5 + 0.49 * Math.tanh((v - mean) * slope));
	}
}
