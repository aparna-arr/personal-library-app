import { MAYBE, photoScore } from './match';
import type { Edition } from './authors';
import { withoutArticle, words } from './text';
import type { BookInfo } from './types';

const HOST = 'https://openlibrary.org';
const FIELDS = 'title,author_name,first_publish_year,cover_i';
/** Open Library allows one request a second from apps that do not identify themselves. */
const GAP = 1000;

let nextSlot = 0;

/** Waits for the next free slot. Someone who gives up while waiting does not use one. */
async function turn(signal?: AbortSignal) {
  for (;;) {
    signal?.throwIfAborted();
    const wait = nextSlot - Date.now();
    if (wait <= 0) break;
    await new Promise((r) => setTimeout(r, wait));
  }
  nextSlot = Date.now() + GAP;
}

/** Tries again when the connection drops or the service is briefly busy. */
async function request(url: string, tries: number, signal?: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    await turn(signal);
    try {
      const limit = AbortSignal.timeout(10_000);
      const res = await fetch(url, { signal: signal && AbortSignal.any ? AbortSignal.any([signal, limit]) : (signal ?? limit) });
      if (res.ok) return res;
      if (attempt >= tries || (res.status < 500 && res.status !== 429)) throw new LookupError(`Open Library answered ${res.status}`);
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt >= tries || error instanceof LookupError || !navigator.onLine) throw error;
    }
  }
}

class LookupError extends Error {}

interface Doc {
  title?: string;
  author_name?: string[];
  first_publish_year?: number;
  cover_i?: number;
  edition_count?: number;
}

function toInfo(d: Doc): BookInfo {
  // Translators, narrators and co-authors come after the author, and nothing says which of these they are.
  const [author = '', ...others] = d.author_name ?? [];
  return {
    title: d.title!,
    author,
    ...(others.length && { also: others.slice(0, 3).join(', ') }),
    ...(d.first_publish_year && { year: d.first_publish_year }),
    ...(d.cover_i && d.cover_i > 0 && { coverId: d.cover_i }),
  };
}

const cache = new Map<string, BookInfo[]>();

async function search(params: Record<string, string>, limit: number, signal?: AbortSignal, tries = 3): Promise<BookInfo[]> {
  const url = `${HOST}/search.json?${new URLSearchParams({ ...params, fields: FIELDS, limit: String(limit) })}`;
  const known = cache.get(url);
  if (known) return known;
  const res = await request(url, tries, signal);
  const { docs = [] } = (await res.json()) as { docs?: Doc[] };
  const books = docs.filter((d) => d.title).map(toInfo);
  cache.set(url, books);
  return books;
}

/** Suggestions while someone types a title or author. */
export async function suggest(query: string, signal?: AbortSignal): Promise<BookInfo[]> {
  const q = words(query);
  if (!q.length) return [];
  // The last word may be unfinished.
  const last = q[q.length - 1]!;
  const text = last.length >= 3 ? [...q.slice(0, -1), `${last}*`].join(' ') : q.join(' ');
  const found = await search({ q: text }, 12, signal);
  // Open Library ranks unfinished words loosely, so put titles that start as typed first.
  const typed = withoutArticle(q).join(' ');
  const rank = (b: BookInfo) => {
    const title = withoutArticle(words(b.title)).join(' ');
    return title === typed ? 0 : title.startsWith(typed) ? 1 : 2;
  };
  return [...found].sort((a, b) => rank(a) - rank(b)).slice(0, 8);
}

/** Books with this title, for finding out who wrote it. */
export async function searchTitle(title: string, signal?: AbortSignal): Promise<Edition[]> {
  const bare = title.replace(/\([^)]*\)/g, ' ').split(/:\s/)[0]!;
  const q = words(bare).join(' ') || words(title).join(' ');
  if (!q) return [];
  const params = new URLSearchParams({ title: q, fields: `${FIELDS},edition_count`, limit: '20' });
  const res = await request(`${HOST}/search.json?${params}`, 2, signal);
  const { docs = [] } = (await res.json()) as { docs?: Doc[] };
  return docs.filter((d) => d.title).map((d) => ({ ...toInfo(d), editions: d.edition_count ?? 1 }));
}

/** A book found by its number, and the other titles it goes by. */
export interface Numbered extends BookInfo {
  otherTitles: string[];
  /** Whether `title` is the one printed on this edition. If not, the book may be known here by another title. */
  ownTitle: boolean;
}

interface EditionRecord {
  title?: string;
  subtitle?: string;
}

/**
 * Finds a book by its number. A search gives the title of the first edition ever, which for a translation is in
 * another language, so the title of the edition itself is asked for too, unless the first title is `enough`.
 */
export async function lookupIsbn(isbn: string, signal?: AbortSignal, enough?: (book: BookInfo) => boolean): Promise<Numbered | undefined> {
  const searching = search({ q: `isbn:${isbn}` }, 1, signal);
  // Asked at the same time, because each answer can take seconds. A failure counts only where it is awaited.
  const asking = request(`${HOST}/api/books?${new URLSearchParams({ bibkeys: `ISBN:${isbn}`, format: 'json', jscmd: 'data' })}`, 2, signal);
  asking.catch(() => {});
  const [work] = await searching;
  if (work && enough?.(work)) return { ...work, isbn, otherTitles: [], ownTitle: false };
  let edition: EditionRecord | undefined;
  try {
    const res = await asking;
    edition = ((await res.json()) as Record<string, EditionRecord>)[`ISBN:${isbn}`];
  } catch (error) {
    signal?.throwIfAborted();
    if (!work) throw error;
  }
  const own = edition?.title && [edition.title, edition.subtitle].filter(Boolean).join(': ');
  if (!work && !own) return undefined;
  const title = own || work!.title;
  const otherTitles = work && words(work.title).join() !== words(title).join() ? [work.title] : [];
  return { author: '', ...work, title, isbn, otherTitles, ownTitle: !!own };
}

/**
 * Finds the book that text read from a photo most likely names. `guesses` are
 * parts of that text that may be a title and author, best first. If none finds
 * the book, one last search accepts any of the words in `text`, because a single
 * misread word is enough to make an ordinary search come back empty.
 */
export async function identify(text: string, guesses: string[], signal?: AbortSignal) {
  const useful = (s: string, min: number) => words(s).filter((w) => w.length >= min || /^\d+$/.test(w)).slice(0, 12);
  const best = (books: BookInfo[]) =>
    books
      .map((book) => ({ book, score: photoScore(text, book) }))
      .filter((m) => m.score >= MAYBE)
      .sort((a, b) => b.score - a.score)[0];
  const attempts = new Set(guesses.map((g) => useful(g, 2).join(' ')).filter((g) => g.length >= 3));
  let found: ReturnType<typeof best>;
  for (const q of attempts) {
    found = best(await search({ q }, 5, signal));
    if (found) return found;
  }
  const anyWord = useful(text, 3).join(' OR ');
  if (!anyWord.includes(' ')) return undefined;
  try {
    return best(await search({ q: anyWord }, 5, signal, 1));
  } catch {
    // Open Library sometimes gives up on a search this broad. The narrower ones were answered.
    signal?.throwIfAborted();
    return undefined;
  }
}

export const coverUrl = (coverId: number, size: 'S' | 'M' | 'L' = 'M') =>
  `https://covers.openlibrary.org/b/id/${coverId}-${size}.jpg`;
