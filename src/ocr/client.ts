import type { Pixels, TextGroup } from './engine';
import type { OcrReply, OcrRequest } from './worker';

export type OcrProgress = (stage: 'loading' | 'reading' | 'looking', fraction: number) => void;

let worker: Worker | undefined;
let nextId = 1;
const jobs = new Map<number, { resolve: (g: TextGroup[]) => void; reject: (e: Error) => void; onProgress?: OcrProgress }>();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<OcrReply>) => {
    const msg = event.data;
    const job = jobs.get(msg.id);
    if (!job) return;
    if (msg.type === 'progress') return job.onProgress?.(msg.stage, msg.done / msg.total);
    jobs.delete(msg.id);
    if (msg.type === 'done') job.resolve(msg.groups);
    else job.reject(new Error(msg.message));
  };
  worker.onerror = (event) => {
    stop(new Error(event.message || 'The text reader stopped.'));
  };
  return worker;
}

/** Ends the reader at once, so a photo that is no longer wanted does not hold up the next one. */
function stop(reason: Error) {
  for (const job of jobs.values()) job.reject(reason);
  jobs.clear();
  worker?.terminate();
  worker = undefined;
}

function send(request: Omit<OcrRequest, 'id' | 'base'>, onProgress?: OcrProgress, signal?: AbortSignal) {
  const id = nextId++;
  return new Promise<TextGroup[]>((resolve, reject) => {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', () => jobs.has(id) && stop(signal.reason as Error), { once: true });
    jobs.set(id, { resolve, reject, onProgress });
    // The worker runs from another folder, so it needs the full address of the models.
    const base = new URL(`${import.meta.env.BASE_URL}ocr/`, document.baseURI).href;
    getWorker().postMessage({ id, base, ...request } satisfies OcrRequest);
  });
}

/** Finds the text in a photo. Runs on this device; the photo is not sent anywhere. */
export const readText = (image: Pixels, detail: number, onProgress?: OcrProgress, signal?: AbortSignal) => send({ image, detail }, onProgress, signal);

/** Downloads the text reader ahead of time, so it works later without a connection. */
export const prepareReader = (onProgress?: OcrProgress) => send({}, onProgress).then(() => {});
