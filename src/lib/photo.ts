import { prepareZXingModule, BarcodeDetector } from 'barcode-detector/ponyfill';
import zxingUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { readText, type OcrProgress } from '../ocr/client';
import type { Pixels, TextGroup } from '../ocr/engine';
import { bestPhotoMatches, DuplicateFinder, explainsCover, SURE, withoutTaglines } from './match';
import { identify, lookupIsbn } from './openlibrary';
import { toIsbn13, words } from './text';
import type { Book, BookInfo } from './types';

prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? zxingUrl : prefix + path) } });

export interface Photo {
  canvas: HTMLCanvasElement;
  pixels: Pixels;
  /** The original picture, for details that are lost at the working size. */
  file: Blob;
}

async function drawPhoto(file: Blob, longestSide: number): Promise<HTMLCanvasElement> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error('This file could not be opened as a photo. Try a JPEG or PNG.');
  }
  const scale = Math.min(1, longestSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.imageSmoothingQuality = 'high';
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

export async function loadPhoto(file: Blob, longestSide: number): Promise<Photo> {
  const canvas = await drawPhoto(file, longestSide);
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  return { canvas, pixels: { data, width: canvas.width, height: canvas.height }, file };
}

/** The reader sees barcodes that are upright or sideways, not ones halfway between. */
function tilted(source: HTMLCanvasElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.ceil(Math.hypot(source.width, source.height));
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate(Math.PI / 4);
  context.drawImage(source, -source.width / 2, -source.height / 2);
  return canvas;
}

/** Sizes to try after the working size: large for a barcode far away, small because shrinking removes blur and grain. */
const BARCODE_SIZES = [3000, 900];

async function readBarcode(photo: Photo): Promise<string | undefined> {
  try {
    const detector = new BarcodeDetector({ formats: ['ean_13'] });
    const read = async (canvas: HTMLCanvasElement) =>
      (await detector.detect(canvas)).map((c) => (/^97[89]/.test(c.rawValue) ? toIsbn13(c.rawValue) : undefined)).find(Boolean);
    let isbn = (await read(photo.canvas)) ?? (await read(tilted(photo.canvas)));
    for (const size of BARCODE_SIZES) isbn ??= await read(await drawPhoto(photo.file, size));
    return isbn;
  } catch {
    return undefined;
  }
}

export type CheckResult =
  /** The book is in the library, owned or wanted. */
  | { kind: 'match'; book: Book }
  /** One of these, but the photo does not settle which. */
  | { kind: 'maybe'; books: Book[]; text: string }
  /** A known book that is not in the library. */
  | { kind: 'absent'; book: BookInfo }
  /** Nothing certain can be said. */
  | { kind: 'unknown'; text: string; offline: boolean };

/** Works out whether the book in a photo is in the library. */
export async function checkBook(photo: Photo, library: Book[], onProgress: OcrProgress, signal: AbortSignal): Promise<CheckResult> {
  const finder = new DuplicateFinder(library);
  let offline = false;
  const isbn = await readBarcode(photo);
  signal.throwIfAborted();
  if (isbn) {
    const direct = finder.find({ title: '', author: '', isbn });
    if (direct) return { kind: 'match', book: direct };
    try {
      const info = await lookupIsbn(isbn, signal);
      if (info) {
        const other = finder.find(info);
        return other ? { kind: 'match', book: other } : { kind: 'absent', book: info };
      }
    } catch {
      signal.throwIfAborted();
      offline = true;
    }
  }
  const groups = await readText(photo.pixels, 960, onProgress);
  signal.throwIfAborted();
  // The title and author are usually the largest words in the photo.
  const lines = withoutTaglines(groups.flatMap((g) => g.lines.map((l) => ({ text: l.text, size: l.box.short })))).sort((a, b) => b.size - a.size);
  const text = lines.map((l) => l.text).join(' ');
  if (!words(text).length) return { kind: 'unknown', text: '', offline };
  const shortText = lines.slice(0, 5).map((l) => l.text).join(' ');
  const matches = bestPhotoMatches(text, library, 4);
  const [best, second] = matches;
  // Never claim a book is owned while large words on the cover are unexplained.
  const fits = matches.filter((m) => m.score >= SURE && explainsCover(lines, m.book));
  if (best && fits[0] === best && (!second || best.score - second.score > 0.03 || fits.length === 1)) return { kind: 'match', book: best.book };
  if (fits.length) return { kind: 'maybe', books: matches.map((m) => m.book), text: shortText };
  try {
    const top = (n: number) => lines.slice(0, n).map((l) => l.text).join(' ');
    const found = await identify(top(6), [top(2), top(3), top(1)], signal);
    if (found && found.score >= SURE && explainsCover(lines, found.book)) {
      const other = finder.find(found.book);
      return other ? { kind: 'match', book: other } : { kind: 'absent', book: found.book };
    }
  } catch {
    signal.throwIfAborted();
    offline = true;
  }
  if (matches.length) return { kind: 'maybe', books: matches.map((m) => m.book), text: shortText };
  return { kind: 'unknown', text: shortText, offline };
}

export interface Spine {
  id: number;
  text: string;
  image: string;
  group: TextGroup;
  state: 'waiting' | 'found' | 'have' | 'unsure';
  /** The lookup did not go through, so trying again may help. */
  failed?: boolean;
  /** The book, or a guess at it when the state is `unsure`. */
  book?: BookInfo;
}

/** Labels that publishers print on spines. */
const IMPRINTS = /^(yearling|newbery|scholastic|laurel leaf|penguin|vintage|puffin|picador|harcourt|apple fiction|point|a novel|bestseller)$/;

export function cleanLines(group: TextGroup): string[] {
  const kept = group.lines
    .map((l) => l.text)
    .filter((t) => !IMPRINTS.test(words(t).join(' ')) && words(t).join('').length > 1);
  return kept.length ? kept : group.lines.map((l) => l.text);
}

/** Finds the spines in a shelf photo. Text too short to name a book is left out. */
export async function readShelf(photo: Photo, library: Book[], onProgress: OcrProgress): Promise<Spine[]> {
  const groups = await readText(photo.pixels, 1600, onProgress);
  return groups
    .filter((g) => cleanLines(g).join('').replace(/[^\p{L}\p{N}]/gu, '').length >= 4)
    .map((group, id) => {
      const text = cleanLines(group).join(' ');
      const [best] = bestPhotoMatches(text, library, 1);
      const have = best && best.score >= SURE;
      return { id, text, group, image: cropSpine(photo.canvas, group), state: have ? 'have' : 'waiting', ...(have && { book: best.book }) };
    });
}

/** A small picture of one spine, turned so the text is level. */
function cropSpine(source: HTMLCanvasElement, group: TextGroup): string {
  const { x, y, width, height } = group.bounds;
  const pad = Math.min(width, height) * 0.25;
  const w = width + pad * 2;
  const h = height + pad * 2;
  const turned = h > w * 1.2;
  const scale = Math.min(1, 480 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((turned ? h : w) * scale));
  canvas.height = Math.max(1, Math.round((turned ? w : h) * scale));
  const c = canvas.getContext('2d')!;
  c.scale(scale, scale);
  if (turned) {
    c.translate(0, w);
    c.rotate(-Math.PI / 2);
  }
  c.drawImage(source, x - pad, y - pad, w, h, 0, 0, w, h);
  return canvas.toDataURL('image/jpeg', 0.75);
}

/** Looks up each spine in turn. Calls `onChange` after every answer. */
export async function identifySpines(spines: Spine[], library: Book[], onChange: (s: Spine) => void, signal: AbortSignal) {
  const mine = new DuplicateFinder(library);
  const seen = new DuplicateFinder<BookInfo>(spines.flatMap((s) => (s.state === 'found' ? [s.book!] : [])));
  let failures = 0;
  for (const spine of spines) {
    if (spine.state !== 'waiting') continue;
    // One short word is never enough to be sure of a book, so do not spend a lookup on it.
    if (words(spine.text).length === 1 && spine.text.length < 10) {
      onChange({ ...spine, state: 'unsure' });
      continue;
    }
    try {
      // The longest line alone is usually the title, without the publisher's name.
      const longest = cleanLines(spine.group).sort((a, b) => b.length - a.length)[0]!;
      const found = await identify(spine.text, [spine.text, longest], signal);
      failures = 0;
      if (!found || found.score < SURE || seen.find(found.book)) {
        const guess = found && !seen.find(found.book) && !mine.find(found.book) ? found.book : undefined;
        onChange({ ...spine, state: 'unsure', ...(guess && { book: guess }) });
        continue;
      }
      seen.add(found.book);
      const have = mine.find(found.book);
      onChange(have ? { ...spine, state: 'have', book: have } : { ...spine, state: 'found', book: found.book });
    } catch {
      if (signal.aborted) return;
      onChange({ ...spine, state: 'unsure', failed: true });
      if (++failures >= 3) throw new Error('Open Library could not be reached, so the remaining spines were not looked up.');
    }
  }
}
