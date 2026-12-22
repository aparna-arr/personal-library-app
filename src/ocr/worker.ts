import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { groupLines, OcrEngine, type Pixels, type TextGroup } from './engine';

export type OcrRequest = { id: number; base: string; image?: Pixels; detail?: number };
export type OcrReply =
  | { id: number; type: 'progress'; stage: 'loading' | 'reading'; done: number; total: number }
  | { id: number; type: 'done'; groups: TextGroup[] }
  | { id: number; type: 'error'; message: string };

const reply = (r: OcrReply) => postMessage(r);
let engine: Promise<OcrEngine> | undefined;

async function load(base: string, onProgress: (done: number, total: number) => void) {
  ort.env.wasm.wasmPaths = { wasm: wasmUrl };
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
  const get = async (name: string) => {
    const res = await fetch(base + name);
    if (!res.ok) throw new Error(`Could not download ${name} (${res.status})`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    onProgress(++done, 4);
    return bytes;
  };
  let done = 0;
  const [det, rec, chars] = await Promise.all([get('det.onnx'), get('rec.onnx'), get('chars.txt')]);
  const options = { executionProviders: ['wasm'] };
  const detector = await ort.InferenceSession.create(det, options);
  const recognizer = await ort.InferenceSession.create(rec, options);
  onProgress(4, 4);
  return new OcrEngine(detector, recognizer, new TextDecoder().decode(chars).split('\n'), (data, dims) => new ort.Tensor('float32', data, dims));
}

// One job at a time: the models cannot run twice at once.
let queue = Promise.resolve();
onmessage = (event: MessageEvent<OcrRequest>) => {
  const { id, base, image, detail } = event.data;
  queue = queue.then(async () => {
    try {
      engine ??= load(base, (done, total) => reply({ id, type: 'progress', stage: 'loading', done, total }));
      const ready = await engine.catch((cause: unknown) => {
        console.warn('Text reader failed to load', cause);
        throw new Error('The text reader could not be downloaded. Check your connection and try again.');
      });
      if (!image) return reply({ id, type: 'done', groups: [] });
      reply({ id, type: 'progress', stage: 'reading', done: 0, total: 1 });
      const lines = await ready.read(image, detail ?? 1280, (done, total) =>
        reply({ id, type: 'progress', stage: 'reading', done, total }),
      );
      reply({ id, type: 'done', groups: groupLines(lines, image) });
    } catch (error) {
      engine = undefined;
      reply({ id, type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  });
};
