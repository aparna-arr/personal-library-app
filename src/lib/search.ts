import type { Book } from './types';
import { distance, oneSpelling, toIsbn13, typosAllowed, undate, withDigits, withoutArticle, words } from './text';
import { otherTitles } from './titles';

interface Entry {
  book: Book;
  title: string[];
  author: string[];
  /** Title without a leading article, for "starts with" and sorting. */
  sortKey: string;
  /** The title with numbers in digits and no spaces, so "catch22" finds "Catch-22". */
  compact: string;
}

/** Words that people add to a search but that say little about the book. */
const FILLER = new Set(['a', 'an', 'the', 'by', 'of', 'and', 'in', 'book', 'novel', 'author']);

const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', vi: '6', vii: '7', viii: '8', ix: '9' };
/** "Henry V" is also typed as "henry 5". A lone V counts only at the end. */
const withRoman = (tokens: string[]) => tokens.map((t, i) => ROMAN[t] ?? (i > 0 && i === tokens.length - 1 && t === 'v' ? '5' : t));

const PARTICLE = /^(le|la|du|de|da|di|del|van|von|der|den|ter|ten|st|saint|mc|mac|o|el|al|san)$/;

/** "Le Guin" is also typed as "leguin", and "van der Berg" as "vanderberg". */
function joinedNames(tokens: string[]): string[] {
  const out: string[] = [];
  tokens.forEach((t, i) => {
    let name = t;
    for (let j = i + 1; j < tokens.length && PARTICLE.test(tokens[j - 1]!); j++) out.push((name += tokens[j]!));
  });
  return out;
}

/** Chinese, Japanese and Korean are written without spaces, so look for the text anywhere. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** "J.K. Rowling" is also typed as "jk rowling". */
function joinedInitials(tokens: string[]): string[] {
  const out: string[] = [];
  let run = '';
  for (const t of [...tokens, '']) {
    if (t.length === 1) run += t;
    else {
      if (run.length > 1) out.push(run);
      run = '';
    }
  }
  return out;
}

/** Keeps every title and author ready in memory, so each keystroke is answered at once. */
export class LibraryIndex {
  private entries: Entry[];

  constructor(books: Book[]) {
    this.entries = books
      .map((book) => {
        const title = words(undate(book.title));
        const digits = withRoman(withDigits(title));
        const more = [...otherTitles(book.title, `${book.author} ${book.also ?? ''}`).flatMap(words), ...oneSpelling(title)].filter((t) => !title.includes(t));
        const author = words(`${book.author} ${book.also ?? ''}`);
        return {
          book,
          title: digits.length === title.length && digits.every((d, i) => d === title[i]) ? [...title, ...more] : [...title, ...digits, ...more],
          author: [...author, ...joinedInitials(author), ...joinedNames(author)],
          sortKey: withoutArticle(title).join(' '),
          compact: digits.join(''),
        };
      })
      .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  }

  get all(): Book[] {
    return this.entries.map((e) => e.book);
  }

  search = (query: string): Book[] => this.find(query).books;

  /** `sure` is false when only a different spelling fits, so "june" for "dune" is a guess and not an answer. */
  find(query: string): { books: Book[]; sure: boolean } {
    const books = this.asTyped(query);
    if (books.length) return { books, sure: true };
    // Only forgive typing mistakes when nothing matches as typed.
    const terms = words(query);
    const useful = withRoman(withDigits(terms)).filter((t) => !FILLER.has(t));
    const typos = this.rank(terms, withoutArticle(terms).join(' '), true);
    return { books: typos.length || !useful.length ? typos : this.rank(useful, useful.join(' '), true), sure: false };
  }

  private asTyped(query: string): Book[] {
    const isbn = /\d{9}/.test(query.replace(/[-\s]/g, '')) ? toIsbn13(query) : undefined;
    if (isbn) return this.entries.filter((e) => e.book.isbn === isbn).map((e) => e.book);
    const terms = words(undate(query));
    if (!terms.length) return this.all;
    const phrase = withoutArticle(terms).join(' ');
    const exact = this.rank(terms, phrase, false);
    if (exact.length) return exact;
    // Then other ways to write the same thing: "slaughterhouse 5", "catch22", "dune by frank herbert".
    const digits = withRoman(withDigits(terms));
    const compact = digits.join('');
    const joined = compact.length >= (NO_SPACES.test(compact) ? 1 : 4) ? this.entries.filter((e) => e.compact.includes(compact)).map((e) => e.book) : [];
    if (joined.length) return joined;
    const useful = oneSpelling(digits).filter((t) => !FILLER.has(t));
    return useful.length ? this.rank(useful, useful.join(' '), false) : [];
  }

  /** Books that fit at least half of a search that found nothing, best first. */
  near(query: string, limit = 5): Book[] {
    const terms = withDigits(words(query)).filter((t) => !FILLER.has(t) && t.length > 1);
    if (terms.length < 2) return [];
    const all = terms.reduce((n, t) => n + t.length, 0);
    return this.entries
      .map((e) => ({
        book: e.book,
        score: terms.reduce((n, t) => n + t.length * Math.max(wordScore(t, e.title, true) * 1.1, wordScore(t, e.author, true)), 0) / all,
      }))
      .filter((h) => h.score >= 0.4)
      .sort((x, y) => y.score - x.score)
      .slice(0, limit)
      .map((h) => h.book);
  }

  private rank(terms: string[], phrase: string, forgiving: boolean): Book[] {
    const hits: { book: Book; score: number }[] = [];
    for (const e of this.entries) {
      let score = 0;
      for (const term of terms) {
        const s = Math.max(wordScore(term, e.title, forgiving) * 1.2, wordScore(term, e.author, forgiving));
        if (!s) {
          score = 0;
          break;
        }
        score += s;
      }
      if (!score) continue;
      if (e.sortKey === phrase) score += 5;
      else if (e.sortKey.startsWith(phrase)) score += 2;
      hits.push({ book: e.book, score });
    }
    // The sort keeps equal scores in title order.
    return hits.sort((a, b) => b.score - a.score).map((h) => h.book);
  }
}

function wordScore(term: string, list: string[], forgiving: boolean): number {
  let best = 0;
  for (const w of list) {
    if (w === term) return 1;
    if (w.startsWith(term)) best = Math.max(best, 0.8);
    else if (forgiving) {
      const max = typosAllowed(term.length);
      // Compare with the start of the word too, because the person may still be typing.
      if (max && (distance(term, w, max) <= max || distance(term, w.slice(0, term.length), max) <= max)) {
        best = Math.max(best, 0.5);
      }
    }
  }
  return best;
}
