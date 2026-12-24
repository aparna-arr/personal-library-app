import type { BookInfo } from './types';
import { distance, looksLikeName, normalize, oneSpelling, typosAllowed, undate, withDigits, withoutArticle, words } from './text';
import { otherTitles } from './titles';

interface TitleParts {
  main: string;
  full: string;
  hasSubtitle: boolean;
  /** The number in "(Discworld, #3)" or "(A Song of Ice and Fire, Book 1)". */
  series?: string;
}

/** "(40th Anniversary Edition)" says which printing it is, not which book. */
/** ": A Novel" is often left out. */
const KIND = /\s*[:;–—-]\s*(an?|the) ((?!graphic|comic)\p{L}+ )?(novel|novella|memoir|thriller|mystery|romance|biography|autobiography)$/iu;
const EDITION = /[([][^)\]]*\b(edition|anniversary|deluxe|paperback|hardcover|illustrated|annotated|reprint|classics|tie-in|unabridged|kindle|audiobook)\b[^)\]]*[)\]]/gi;
const SERIES = /\(([^)]*?)[\s,]*(?:#|\bbook\s|\bvol(?:ume)?\b\.?)\s*([\d.]+)[^)]*\)/i;

function titleParts(given: string): TitleParts {
  const title = undate(given);
  const [, seriesName = '', series] = title.match(SERIES) ?? [];
  const bare =
    title
      .replace(new RegExp(SERIES, 'gi'), ' ')
      .replace(EDITION, ' ')
      // "Frankenstein; or, The Modern Prometheus"
      .replace(/;\s*or\b.*/i, ' ')
      .trim()
      .replace(KIND, '')
      .replace(/^(.+), (the|an?)$/i, '$2 $1') || title;
  const cut = bare.search(/[:;]\s|\s[-–—]\s/);
  const clean = (s: string) => withDigits(withoutArticle(oneSpelling(words(s))).map((w) => (w === 'volume' ? 'vol' : w))).join(' ');
  const main = clean(cut > 0 ? bare.slice(0, cut) : bare);
  let full = clean(bare);
  // The volumes of a series that all have its name: "Saga (Saga, #2)" is not "Saga".
  if (series && Number(series) !== 1 && clean(seriesName) === full) full += ` vol ${series}`;
  return { main: main || full, full, hasSubtitle: cut > 0 && main !== full, ...(series && { series }) };
}

interface Name {
  given: string;
  last: string;
  /** Every word, in alphabetical order, because "Liu Cixin" is also written "Cixin Liu". */
  all: string;
  joined: string;
}

const SUFFIX = /^(jr|sr|ii|iii|phd|md|dr)$/;

/** Splits "Terry Pratchett, Neil Gaiman" into people, and reads "Le Guin, Ursula K." as one. */
function people(author: string): Name[] {
  const read = (name: string): Name[] => {
    const w = words(name).filter((t) => !SUFFIX.test(t));
    if (!w.length) return [];
    return [{ given: w.length > 1 ? w[0]! : '', last: w[w.length - 1]!, all: [...w].sort().join(' '), joined: w.join('') }];
  };
  const parts = author.split(',').map((p) => p.trim()).filter(Boolean);
  const oneName = parts.length === 2 && !/[;&]|\sand\s/i.test(author) && (words(parts[1]!).length === 1 || words(parts[0]!).length === 1 || /\b\p{L}\.?$/u.test(parts[1]!));
  // "Homer, Emily Wilson" looks the same as "Tolkien, John Ronald", so keep both readings.
  return [...(oneName ? read(`${parts[1]} ${parts[0]}`) : []), ...author.split(/[;,&]|\band\b/i).flatMap((n) => (oneName && words(n).length === 1 ? [] : read(n)))];
}

/** Whether "J." or "Jo" can stand for "Joanne", and "Fyodor" for "Feodor". */
const sameGiven = (a: string, b: string) =>
  !a || !b || (a[0] === b[0] && (a.startsWith(b) || b.startsWith(a) || distance(a, b, 2) <= Math.min(2, Math.floor(Math.max(a.length, b.length) / 3))));

const samePerson = (a: Name, b: Name) =>
  a.all === b.all ||
  a.joined === b.joined ||
  (sameGiven(a.given, b.given) &&
    (a.last === b.last ||
      (a.last.length >= 6 && b.last.length >= 6 && !!a.given && !!b.given && distance(a.last, b.last, 1) <= 1) ||
      // "LeGuin" and "Le Guin"
      (a.last.length >= 5 && b.joined.endsWith(a.last)) ||
      (b.last.length >= 5 && a.joined.endsWith(b.last))));

const LATIN = /\p{Script=Latin}/u;
export const sameScript = (a: string, b: string) => LATIN.test(a) === LATIN.test(b);

/** Whether two books can be by the same person. A missing author fits anyone. */
export function sameAuthor(a: string, b: string): boolean {
  if (!a.trim() || !b.trim() || normalize(a) === normalize(b)) return true;
  // "Фёдор Достоевский" cannot be compared with "Fyodor Dostoevsky", so do not call them different.
  if (!sameScript(a, b)) return true;
  const others = people(b);
  return people(a).some((x) => others.some((y) => samePerson(x, y)));
}

const names = (b: BookInfo) => (b.author && b.also ? `${b.author}, ${b.also}` : b.author);

/** Whether two records are the same work, even in different editions. */
export function sameBook(a: BookInfo, b: BookInfo): boolean {
  if (a.isbn && a.isbn === b.isbn) return true;
  const x = titleParts(a.title);
  const y = titleParts(b.title);
  if (x.series && y.series && x.series !== y.series) return false;
  const alike = !!x.full && (x.full === y.full || otherTitles(a.title, names(a)).some((t) => titleParts(t).full === y.full) || otherTitles(b.title, names(b)).some((t) => titleParts(t).full === x.full));
  if (!alike) return false;
  return sameAuthor(names(a), names(b));
}

/** Words after the ":" that announce another book, not a longer name for the same one. */
const ANOTHER = /\b(graphic|comics?|manga|vol|volume|book \d+|part \d+|companion|guide|workbook|journal|cookbook|colou?ring|untold|sequel|prequel|omnibus|box(ed)? set)\b/i;

/**
 * Whether two records may be the same work, which only the person can tell: "Sapiens" is "Sapiens: A Brief History",
 * but "Mistborn" is not "Mistborn: Secret History".
 */
export function maybeSameBook(a: BookInfo, b: BookInfo): boolean {
  const x = titleParts(a.title);
  const y = titleParts(b.title);
  if (x.hasSubtitle === y.hasSubtitle || !x.main || x.main !== y.main || (x.series && y.series && x.series !== y.series)) return false;
  const long = x.hasSubtitle ? x : y;
  return !ANOTHER.test(long.full.slice(long.main.length)) && sameAuthor(names(a), names(b));
}

/** Finds copies of a book quickly in a large list. */
export class DuplicateFinder<T extends BookInfo> {
  private byIsbn = new Map<string, T>();
  private byTitle = new Map<string, T[]>();

  constructor(books: Iterable<T> = []) {
    for (const b of books) this.add(b);
  }

  /** A book sold under two titles is found under both. */
  private keys = (book: BookInfo) => new Set([book.title, ...otherTitles(book.title, names(book))].map((t) => titleParts(t).main));

  add(book: T) {
    if (book.isbn) this.byIsbn.set(book.isbn, book);
    for (const key of this.keys(book)) {
      const list = this.byTitle.get(key);
      if (list) list.push(book);
      else this.byTitle.set(key, [book]);
    }
  }

  /** Puts the new details of a book in place of the old ones. */
  replace(old: T, book: T) {
    for (const key of this.keys(old)) {
      const list = this.byTitle.get(key);
      if (list?.includes(old)) list.splice(list.indexOf(old), 1);
    }
    this.add(book);
  }

  find(book: BookInfo, except?: ReadonlySet<T>): T | undefined {
    const byIsbn = book.isbn ? this.byIsbn.get(book.isbn) : undefined;
    if (byIsbn && !except?.has(byIsbn)) return byIsbn;
    const same = this.byTitle.get(titleParts(book.title).main)?.filter((b) => sameBook(b, book) && !except?.has(b));
    // A copy with an author says more than one without.
    return same?.find((b) => b.author) ?? same?.[0];
  }

  /** A book with a longer or shorter title that may be this one. */
  findMaybe(book: BookInfo): T | undefined {
    return this.byTitle.get(titleParts(book.title).main)?.find((b) => maybeSameBook(b, book));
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
  const last = people(names(book)).map((p) => p.last).filter((w) => w.length > 1);
  // Names are often cut off at the edge of a spine: "Docto" for Doctorow, "Prau" for DuPrau.
  const cutOff = (w: string) => seen.some((s) => s.length >= 4 && (w.endsWith(s) || (s.length >= 5 && w.startsWith(s.slice(0, 5)))));
  const author = Math.max(0, ...last.map((w) => found(w) || (cutOff(w) ? 0.7 : 0)));
  // A short title alone ("It", "Emma") proves little without the author.
  const strong = main.replace(/ /g, '').length >= 10 && titleWords.length >= 2;
  // Text that neither title nor author explains suggests a different, longer title.
  const known = new Set([...withDigits(words(book.title)), ...words(names(book))]);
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

/** Words that publishers print on covers and spines, which say nothing about which book it is. */
const PRINT = new RegExp(
  `^(${[
    'novels? books? stories story memoir classics? edition volume vol modern library press fiction nonfiction new york times million copies sold number bestsell\\w* best selling seller film movie tv series season \\d+th anniversary',
    'heartbreaking brilliant stunning gripping unputdownable masterpiece extraordinary beautiful funny winner winning award prize shortlisted longlisted',
    'penguin vintage puffin picador harper\\w* collins scholastic signet bantam oxford cambridge tor ace orbit faber bloomsbury del rey knopf doubleday random house hachette macmillan simon schuster little brown gollancz orion hodder stoughton headline virago anchor riverhead viking ballantine berkley daw avon norton grove farrar straus giroux dover everyman wordsworth usborne walker abacus arrow corgi granta canongate mariner dutton putnam crown scribner atria celadon tinder pan yearling newbery',
    '\\d',
  ].join(' ').split(' ').join('|')})$`,
);

/** The volume that some text names, as in "Vol. 7", "Book Two" or "#3". */
const volumeOf = (text: string) => Number(withDigits(words(text.replace(/#\s*(?=\d)/g, ' vol '))).join(' ').match(/\b(?:vol|volume|book|part)\s(\d{1,3})\b/)?.[1]) || undefined;

const content = (text: string) => withDigits(words(text)).filter((w) => w.length > 2 && !SMALL_WORDS.has(w) && !PRINT.test(w));

/** Tells which words on a cover belong to a book. */
function wordsOf(book: BookInfo) {
  const title = [...withDigits(words(book.title)), ...words(book.title)];
  const known = [...title, ...words(names(book))];
  const joined = [...words(book.title), ...words(names(book))].join('');
  const isKnown = (w: string, list = known) =>
    list.some((k) => distance(w, k, 2) <= typosAllowed(w.length)) || joined.includes(w) || list.some((k) => k.length >= 5 && w.includes(k) && joined.includes(k) && w.length > 9);
  return { title, isKnown };
}

/**
 * Whether the words on a cover fit a book. If not, it is another one, such as "Foundation and Empire". On a spine, a
 * line of its own is often the publisher, so only lines with words of the title count.
 */
export function explainsCover(lines: CoverLine[], book: BookInfo, spine = false): boolean {
  const largest = Math.max(...lines.map((l) => l.size));
  const { title, isKnown } = wordsOf(book);

  const volume = volumeOf(lines.map((l) => l.text).join(' '));
  const own = volumeOf(book.title);
  if (volume && volume !== (own ?? 1)) return false;
  // "ONE PIECE 7" names a volume too: the title with a number after it.
  const numbered = (text: string) => {
    const [, before = '', n] = withDigits(words(text)).join(' ').match(/^(.+) (\d{1,3})$/) ?? [];
    return !!n && Number(n) !== own && content(before).length > 0 && content(before).every((w) => isKnown(w, title));
  };
  if (own && lines.some((l) => numbered(l.text))) return false;

  return lines.every((l) => {
    const list = content(l.text);
    if (list.every((w) => isKnown(w))) return true;
    if (!spine && l.size >= largest * 0.6) return false;
    // "The Annotated Hobbit", in any size. A longer line is a sentence about the book.
    return !(list.some((w) => title.includes(w)) && list.length <= 6);
  });
}

/** A short line on a cover that the book does not explain. It may be praise, or the rest of a title such as "MESSIAH". */
export function strangeLine(lines: CoverLine[], book: BookInfo): string | undefined {
  const largest = Math.max(...lines.map((l) => l.size));
  const { isKnown } = wordsOf(book);
  return lines.find((l) => {
    const list = content(l.text);
    return l.size >= largest * 0.33 && list.length <= 3 && list.some((w) => !isKnown(w));
  })?.text;
}

/** Enough to say "this is it". */
export const SURE = 0.75;
/** Enough to offer as a guess. */
export const MAYBE = 0.5;

/** The best fits, each with the title it goes by on the cover, which may be another one than in the library. */
export function bestPhotoMatches<T extends BookInfo>(text: string, books: T[], limit = 3) {
  return books
    .map((book) => {
      const variants: BookInfo[] = [book, ...otherTitles(book.title, names(book)).map((title) => ({ ...book, title }))];
      const [best] = variants.map((shown) => ({ book, shown, score: photoScore(text, shown) })).sort((a, b) => b.score - a.score);
      return best!;
    })
    .filter((m) => m.score >= MAYBE)
    .sort((a, b) => b.score - a.score || b.book.title.length - a.book.title.length)
    .slice(0, limit);
}
