export type Block = [string, string, number | null];
export function parseCue(raw: string): number | null | undefined {
	const text = raw.trim();
	if (!text) return null;
	const hit = /^(?:(\d{1,5}):)?(\d{1,6})(?:[.,](\d{1,3}))?$/.exec(text);
	if (!hit || (hit[1] !== undefined && Number(hit[2]) >= 60)) return undefined;
	return (
		(Number(hit[1] ?? 0) * 60 + Number(hit[2])) * 1000 +
		Number((hit[3] ?? "").padEnd(3, "0"))
	);
}
export function cueText(ms: number | null) {
	if (ms === null) return "";
	return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
}
export function activeCue(blocks: Block[], position: number) {
	let index = -1,
		last = -1;
	for (let i = 0; i < blocks.length; i++) {
		const cue = blocks[i][2];
		if (cue !== null && cue <= position && cue >= last) {
			index = i;
			last = cue;
		}
	}
	return index;
}
