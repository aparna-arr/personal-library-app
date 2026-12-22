import { words, withoutArticle } from './text';
import type { Book } from './types';

export const SORTS = { title: 'Title', author: 'Author last name', added: 'Date added, newest first' };
export type SortBy = keyof typeof SORTS;

const SUFFIX = /^(jr|sr|ii|iii|iv|phd|md)$/;
/** Le Guin and du Maurier are filed under their first word. */
const ALWAYS = /^(le|la|du)$/i;
/** Van Dyke is filed under V, but Simone de Beauvoir under B. */
const WHEN_CAPITAL = /^(De|Del|Della|Den|Der|Di|Da|Van|Von|Ter|Ten|Mac|Mc|El|Al|Ben)$/;

/** The first author with the last name in front, for sorting. Empty without an author. */
export function authorKey(author: string): string {
  const names = (author.split(/[,;&]|\sand\s/i)[0] ?? '').trim().split(/\s+/).filter((n) => words(n).length);
  while (names.length > 1 && SUFFIX.test(words(names.at(-1)!).join(''))) names.pop();
  let start = names.length - 1;
  while (start > 1 && (ALWAYS.test(names[start - 1]!) || WHEN_CAPITAL.test(names[start - 1]!))) start--;
  return words([...names.slice(start), ...names.slice(0, Math.max(start, 0))].join(' ')).join(' ');
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function sortBooks(books: Book[], by: SortBy): Book[] {
  return books
    .map((book) => ({ book, title: withoutArticle(words(book.title)).join(' '), author: by === 'author' ? authorKey(book.author) : '' }))
    .sort((a, b) => {
      if (by === 'added') return compare(b.book.addedAt, a.book.addedAt) || compare(a.title, b.title);
      // Books without an author go last.
      if (by === 'author') return Number(!a.author) - Number(!b.author) || compare(a.author, b.author) || compare(a.title, b.title);
      return compare(a.title, b.title);
    })
    .map((e) => e.book);
}
