export type Song = { id: number; tags: { title: string; artist: string } };
function words(text: string) {
	return text
		.normalize("NFKC")
		.toLowerCase()
		.replace(/\b(official|video|audio|lyrics|hd|visualizer)\b/g, " ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}
export function rank(songs: Song[], title: string, artist: string) {
	const target = words(title),
		by = words(artist);
	return songs
		.map(({ id, tags }) => {
			const name = words(tags.title),
				author = words(tags.artist);
			let score = 0;
			if (name && target) {
				if (name === target) score = 4;
				else if (name.length >= 3 && ` ${target} `.includes(` ${name} `))
					score = 2;
				else if (target.length >= 3 && ` ${name} `.includes(` ${target} `))
					score = 1;
			}
			if (score && by && author && (by === author || target.includes(author)))
				score += 1;
			return {
				id,
				name: [tags.title, tags.artist].filter(Boolean).join(" · "),
				score,
			};
		})
		.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}
