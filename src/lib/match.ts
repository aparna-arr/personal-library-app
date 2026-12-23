import type { BookInfo } from './types';
import { distance, looksLikeName, normalize, typosAllowed, withDigits, withoutArticle, words } from './text';

interface TitleParts {
  main: string;
  full: string;
  hasSubtitle: boolean;
  /** The number in "(Discworld, #3)". */
  series?: string;
}

/** "(40th Anniversary Edition)" says which printing it is, not which book. */
const EDITION = /\([^)]*\b(edition|anniversary|deluxe|paperback|hardcover|illustrated|reprint|classics|tie-in|unabridged)\b[^)]*\)/gi;

function titleParts(title: string): TitleParts {
  const series = title.match(/\([^)]*#\s*([\d.]+)[^)]*\)/)?.[1];
  const bare =
    title
      .replace(/\([^)]*#[^)]*\)/g, ' ')
      .replace(EDITION, ' ')
      .trim()
      .replace(/^(.+), (the|an?)$/i, '$2 $1') || title;
  const cut = bare.search(/[:;]\s|\s[-–—]\s/);
  const clean = (s: string) => withDigits(withoutArticle(words(s)).map((w) => (w === 'volume' ? 'vol' : w))).join(' ');
  const main = clean(cut > 0 ? bare.slice(0, cut) : bare);
  const full = clean(bare);
  return { main: main || full, full, hasSubtitle: cut > 0 && main !== full, series };
}

/** The last word of each name, whether written "Ursula K. Le Guin" or "Le Guin, Ursula K.". */
function surnames(author: string): { last: Set<string>; all: Set<string> } {
  const last = new Set<string>();
  for (const name of author.split(/[;,&]|\band\b/i)) {
    const w = words(name).filter((t) => t.length > 1 && !/^(jr|sr|ii|iii|phd|md)$/.test(t));
    if (w.length) last.add(w[w.length - 1]!);
  }
  return { last, all: new Set(words(author)) };
}

function sameAuthor(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return true;
  if (normalize(a) === normalize(b)) return true;
  const x = surnames(a);
  const y = surnames(b);
  const sharedNames = [...x.all].filter((t) => t.length > 1 && y.all.has(t));
  return sharedNames.some((t) => x.last.has(t) && y.last.has(t));
}

const names = (b: BookInfo) => (b.author && b.also ? `${b.author}, ${b.also}` : b.author);

/** Whether two records are the same work, even in different editions. */
export function sameBook(a: BookInfo, b: BookInfo): boolean {
  if (a.isbn && a.isbn === b.isbn) return true;
  const x = titleParts(a.title);
  const y = titleParts(b.title);
  if (!x.full || !y.full) return false;
  if (x.series && y.series && x.series !== y.series) return false;
  // "Sapiens" is "Sapiens: A Brief History", but "Star Wars: Aftermath" is not "Star Wars: Bloodline".
  const titlesMatch =
    x.full === y.full || (x.hasSubtitle !== y.hasSubtitle && x.main === y.main);
  return titlesMatch && sameAuthor(names(a), names(b));
}

/** Finds copies of a book quickly in a large list. */
export class DuplicateFinder<T extends BookInfo> {
  private byIsbn = new Map<string, T>();
  private byTitle = new Map<string, T[]>();

  constructor(books: Iterable<T> = []) {
    for (const b of books) this.add(b);
  }

  add(book: T) {
    if (book.isbn) this.byIsbn.set(book.isbn, book);
    const key = titleParts(book.title).main;
    const list = this.byTitle.get(key);
    if (list) list.push(book);
    else this.byTitle.set(key, [book]);
  }

  find(book: BookInfo): T | undefined {
    const byIsbn = book.isbn ? this.byIsbn.get(book.isbn) : undefined;
    return byIsbn ?? this.byTitle.get(titleParts(book.title).main)?.find((b) => sameBook(b, book));
  }
}

const SMALL_WORDS = new Set(['a', 'an', 'the', 'of', 'and', 'in', 'on', 'to', 'for', 'by', 'at', 'is', 'my']);

/**
 * How well text read from a photo fits a book, from 0 to 1.
 * Forgives misread letters, missing spaces and extra words such as the publisher.
 */
export function photoScore(text: string, book: BookInfo): number {
  const seen = withDigits(words(text));
  const joined = seen.join('');
  if (!joined) return 0;
  const found = (w: string) => {
    if (seen.includes(w)) return 1;
    const max = typosAllowed(w.length);
    if (max && seen.some((s) => distance(s, w, max) <= max)) return 0.85;
    return w.length >= 5 && joined.includes(w) ? 0.9 : 0;
  };
  const cover = (list: string[]) => {
    let got = 0;
    let all = 0;
    for (const w of list) {
      const weight = SMALL_WORDS.has(w) ? 0.3 : Math.min(w.length, 8);
      all += weight;
      got += weight * found(w);
    }
    return all ? got / all : 0;
  };
  const { main } = titleParts(book.title);
  const titleWords = main.split(' ');
  const title = joined.includes(titleWords.join('')) && main.length >= 6 ? 1 : cover(titleWords);
  const { last } = surnames(book.author);
  // Names are often cut off at the edge of a spine: "Docto" for Doctorow, "Prau" for DuPrau.
  const cutOff = (w: string) => seen.some((s) => s.length >= 4 && (w.endsWith(s) || (s.length >= 5 && w.startsWith(s.slice(0, 5)))));
  const author = Math.max(0, ...[...last].map((w) => found(w) || (cutOff(w) ? 0.7 : 0)));
  // A short title alone ("It", "Emma") proves little without the author.
  const strong = main.replace(/ /g, '').length >= 10 && titleWords.length >= 2;
  // Text that neither title nor author explains suggests a different, longer title.
  const known = new Set([...withDigits(words(book.title)), ...words(book.author)]);
  const extra = seen.filter((s) => s.length > 3 && ![...known].some((k) => distance(s, k, 1) <= 1)).length;
  const doubt = author > 0 ? Math.min(0.15, extra * 0.03) : Math.min(0.3, extra * 0.06);
  return Math.max(0, (author > 0 || strong ? title * 0.8 + author * 0.2 : title * 0.55) - doubt);
}

export interface CoverLine {
  text: string;
  /** Height of the letters. */
  size: number;
}

const TAGLINE = /\b(authors? of|winner|winning|creator of|sequel|prequel|follow ?-?up|companion to|best ?-?sell|prize|praise|now a major|from the|by the author|introduction|foreword|translated)\b/i;

/** Leaves out small print such as "author of The Stand", which names other books. */
export function withoutTaglines(lines: CoverLine[]): CoverLine[] {
  const largest = Math.max(...lines.map((l) => l.size));
  let after: CoverLine | undefined;
  return lines.filter((l) => {
    const small = l.size < largest * 0.75;
    const isTagline = small && TAGLINE.test(l.text);
    // A tagline often runs on to the next line in the same size.
    const runsOn = small && after && Math.abs(l.size - after.size) < after.size * 0.2 && !looksLikeName(l.text);
    after = isTagline || runsOn ? l : undefined;
    return !after;
  });
}

/** Whether the largest words on a cover are all accounted for. If not, it is another book, such as "Foundation and Empire". */
export function explainsCover(lines: CoverLine[], book: BookInfo): boolean {
  const largest = Math.max(...lines.map((l) => l.size));
  const known = [...withDigits(words(book.title)), ...words(book.title), ...words(names(book))];
  const joined = [...words(book.title), ...words(book.author)].join('');
  const ignore = /^(novel|book|stories|classics?|edition|penguin|vintage|volume|vol|\d)$/;
  return withDigits(words(lines.filter((l) => l.size >= largest * 0.6).map((l) => l.text).join(' ')))
    .filter((w) => w.length > 2 && !SMALL_WORDS.has(w) && !ignore.test(w))
    .every((w) => known.some((k) => distance(w, k, 2) <= typosAllowed(w.length)) || joined.includes(w) || known.some((k) => k.length >= 5 && w.includes(k) && joined.includes(k) && w.length > 9));
}

/** Enough to say "this is it". */
export const SURE = 0.75;
/** Enough to offer as a guess. */
export const MAYBE = 0.5;

export function bestPhotoMatches<T extends BookInfo>(text: string, books: T[], limit = 3) {
  return books
    .map((book) => ({ book, score: photoScore(text, book) }))
    .filter((m) => m.score >= MAYBE)
    .sort((a, b) => b.score - a.score || b.book.title.length - a.book.title.length)
    .slice(0, limit);
}
