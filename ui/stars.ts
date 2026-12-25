// Limit decorative updates independently of the display's refresh rate.
const sky = document.getElementById("galaxy");
const disc = document.getElementById("spiral");
const reduce = matchMedia("(prefers-reduced-motion: reduce)");
const flags = document.documentElement.classList;
let seed = 75;
function random() {
	seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
	return seed / 4294967296;
}
const stars: { point: HTMLElement; period: number; offset: number }[] = [];
let timer: number | undefined;
let phase = 0,
	previous = 0;
function frame() {
	if (!disc) return;
	const now = performance.now();
	phase += Math.min(now - previous, 500);
	previous = now;
	if (!flags.contains("no-rotate"))
		disc.style.transform = `rotate(${(phase * 360) / 300000}deg)`;
	if (!flags.contains("no-twinkle")) {
		for (const star of stars) {
			const v = Math.max(0, Math.sin(phase / star.period + star.offset));
			const opacity = String(Math.round(v * v * 100) / 100);
			if (star.point.style.opacity !== opacity)
				star.point.style.opacity = opacity;
		}
	}
}
function refresh() {
	clearInterval(timer);
	const twinkle = !flags.contains("no-twinkle");
	const animate =
		!reduce.matches &&
		!flags.contains("no-motion") &&
		!flags.contains("no-showSky");
	if (!twinkle || !animate)
		for (const { point } of stars) point.style.opacity = ".48";
	if (document.hidden || !animate || (!twinkle && flags.contains("no-rotate")))
		return;
	previous = performance.now();
	frame();
	timer = window.setInterval(frame, document.hasFocus() ? 165 : 500);
}
if (sky && disc) {
	const dust = document.createElement("span");
	dust.className = "dust";
	dust.style.boxShadow = Array.from(
		{ length: 620 },
		() =>
			`${random() * 100}vw ${random() * 100}vh ${random() > 0.9 ? 1 : 0}px rgba(255,255,255,${0.11 + random() * 0.56})`,
	).join(",");
	sky.append(dust);
	const field = document.createDocumentFragment();
	for (let n = 0; n < 40; n++) {
		const point = document.createElement("span");
		point.className = "star";
		point.style.left = `${random() * 100}%`;
		point.style.top = `${random() * 100}%`;
		point.style.width = `${1 + random() * 1.7}px`;
		stars.push({
			point,
			period: 800 + random() * 1100,
			offset: random() * Math.PI * 2,
		});
		field.append(point);
	}
	sky.append(field);
	new MutationObserver(refresh).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["class"],
	});
	window.addEventListener("focus", refresh);
	window.addEventListener("blur", refresh);
	document.addEventListener("visibilitychange", refresh);
	reduce.addEventListener("change", refresh);
	refresh();
}
