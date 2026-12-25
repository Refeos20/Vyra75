// A fixed distant star field with a few independent points of variable light.
const sky = document.getElementById("galaxy");
if (sky) {
	let seed = 75;
	const random = () => {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed / 4294967296;
	};
	const dust = document.createElement("span");
	dust.className = "dust";
	dust.style.boxShadow = Array.from(
		{ length: 760 },
		() =>
			`${random() * 100}vw ${random() * 100}vh ${random() > 0.9 ? 1 : 0}px rgba(231,225,255,${0.11 + random() * 0.56})`,
	).join(",");
	sky.append(dust);
	const field = document.createDocumentFragment();
	for (let n = 0; n < 56; n++) {
		const point = document.createElement("span");
		point.className = "star";
		point.style.left = `${random() * 100}%`;
		point.style.top = `${random() * 100}%`;
		point.style.width = `${1 + random() * 1.7}px`;
		point.style.animationDuration = `${4 + random() * 8}s`;
		point.style.animationDelay = `-${random() * 12}s`;
		field.append(point);
	}
	sky.append(field);
}
