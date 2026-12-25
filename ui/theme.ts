const hue = document.querySelector<HTMLInputElement>("#hue");
const theme = document.querySelector<HTMLButtonElement>("#theme");
const panel = document.getElementById("spectrum");
if (hue && theme && panel) {
	function apply(value: string) {
		document.documentElement.style.setProperty("--hue", value);
	}
	hue.value = localStorage.getItem("vyra-hue") ?? "266";
	apply(hue.value);
	hue.oninput = () => apply(hue.value);
	hue.onchange = () => localStorage.setItem("vyra-hue", hue.value);
	document.getElementById("purple")?.addEventListener("click", () => {
		hue.value = "266";
		apply(hue.value);
		localStorage.removeItem("vyra-hue");
	});
	const open = (enabled: boolean) => {
		panel.inert = !enabled;
		theme.setAttribute("aria-expanded", String(enabled));
	};
	theme.onclick = () => open(panel.inert);
	document.addEventListener("pointerdown", (e) => {
		if (!document.getElementById("tint")?.contains(e.target as Node))
			open(false);
	});
	document.addEventListener("keydown", (e) => {
		if (e.key === "Escape") open(false);
	});
}
