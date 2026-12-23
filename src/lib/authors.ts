import { sameBook } from './match';
import { withoutArticle, words } from './text';
import type { AuthorLookup, BookInfo } from './types';

export interface Edition extends BookInfo {
  /** How many editions exist, which tells a well-known book from an obscure one with the same title. */
  editions: number;
}

/** Decides who wrote a book known only by its title. */
export function chooseAuthor(title: string, found: Edition[]): AuthorLookup {
  const byAuthor = new Map<string, Edition>();
  for (const book of found) {
    if (!book.author || !sameBook({ title, author: '' }, { title: book.title, author: '' })) continue;
    const name = words(book.author.split(',')[0]!).join(' ');
    const known = byAuthor.get(name);
    if (known) known.editions += book.editions;
    else byAuthor.set(name, { ...book });
  }
  const [best, second, ...rest] = [...byAuthor.values()].sort((a, b) => b.editions - a.editions);
  const plain = ({ editions: _, ...info }: Edition): BookInfo => info;
  const options = [best, second, ...rest].flatMap((b) => (b ? [plain(b)] : [])).slice(0, 5);
  if (!best) return { state: 'unknown', options };
  const distinctive = withoutArticle(words(title)).length >= 3;
  const sure = second ? best.editions >= 5 && best.editions >= second.editions * 5 : best.editions >= 3 || distinctive;
  return { state: sure ? 'found' : 'unsure', options };
}
