import type { Book } from './types';
import { distance, toIsbn13, typosAllowed, withoutArticle, words } from './text';

interface Entry {
  book: Book;
  title: string[];
  author: string[];
  /** Title without a leading article, for "starts with" and sorting. */
  sortKey: string;
}

/** Keeps every title and author ready in memory, so each keystroke is answered at once. */
export class LibraryIndex {
  private entries: Entry[];

  constructor(books: Book[]) {
    this.entries = books
      .map((book) => {
        const title = words(book.title);
        return { book, title, author: words(book.author), sortKey: withoutArticle(title).join(' ') };
      })
      .sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  }

  get all(): Book[] {
    return this.entries.map((e) => e.book);
  }

  search(query: string): Book[] {
    const isbn = /\d{9}/.test(query.replace(/[-\s]/g, '')) ? toIsbn13(query) : undefined;
    if (isbn) return this.entries.filter((e) => e.book.isbn === isbn).map((e) => e.book);
    const terms = words(query);
    if (!terms.length) return this.all;
    const phrase = withoutArticle(terms).join(' ');
    const exact = this.rank(terms, phrase, false);
    // Only forgive typing mistakes when nothing matches as typed.
    return exact.length ? exact : this.rank(terms, phrase, true);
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
