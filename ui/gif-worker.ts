import { GifWriter } from "./gif.js";

let writer: GifWriter | undefined;
globalThis.onmessage = (event: MessageEvent) => {
	try {
		const { width, height, pixels, delay, done } = event.data;
		writer ??= new GifWriter(width, height);
		writer.frame(pixels, delay);
		if (done) {
			const bytes = writer.finish();
			globalThis.postMessage({ bytes }, { transfer: [bytes.buffer] });
			writer = undefined;
		} else globalThis.postMessage({ ready: true });
	} catch (e) {
		globalThis.postMessage({ error: String(e) });
	}
};
