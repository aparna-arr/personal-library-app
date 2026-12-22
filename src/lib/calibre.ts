import type { Database } from 'sql.js';
import { toIsbn13, toTimestamp } from './text';
import type { BookInfo, NewBook } from './types';

type CalibreBook = Omit<NewBook, 'status'>;

/** Calibre writes "Unknown" for a missing author and the year 101 for a missing date. */
function toBook(id: string, title: string, authors: string[], isbn: string, published: string, added: string): CalibreBook {
  const names = authors.map((n) => n.trim()).filter((n) => n && n !== 'Unknown');
  const isbn13 = toIsbn13(isbn);
  const year = Number(/^\d{4}/.exec(published)?.[0]);
  const info: BookInfo = {
    title: title.replace(/\s+/g, ' ').trim(),
    author: names.map(givenNameFirst).join(', '),
    ...(isbn13 && { isbn: isbn13 }),
    ...(year >= 1000 && { year }),
  };
  const addedAt = toTimestamp(added);
  return { ...info, ...(addedAt && { addedAt }), ...(id && { calibre: { id, seen: info } }) };
}

function givenNameFirst(name: string): string {
  const parts = name.split(/,\s*/);
  return parts.length === 2 && !/^(jr|sr|ii|iii|iv|ph\.?d|m\.?d)\.?$/i.test(parts[1]!) ? `${parts[1]} ${parts[0]}` : parts.join(' ');
}

/** Reads metadata.db, the file in which Calibre keeps its list of books. */
export function booksFromCalibreDb(db: Database): CalibreBook[] {
  const [result] = db.exec(`
    SELECT b.id, b.uuid, b.title, b.pubdate, b.timestamp, a.name,
      (SELECT val FROM identifiers i WHERE i.book = b.id AND i.type = 'isbn')
    FROM books b
    LEFT JOIN books_authors_link l ON l.book = b.id
    LEFT JOIN authors a ON a.id = l.author
    ORDER BY b.id, l.id`);
  const found = new Map<unknown, { fields: string[]; authors: string[] }>();
  for (const [rowId, uuid, title, published, added, author, isbn] of result?.values ?? []) {
    const book = found.get(rowId) ?? { fields: [uuid, title, isbn, published, added].map((v) => String(v ?? '')), authors: [] };
    // Calibre stores a comma inside a name as "|".
    if (author) book.authors.push(String(author).replace(/\|/g, ','));
    found.set(rowId, book);
  }
  return [...found.values()].map(({ fields: [uuid, title, isbn, published, added], authors }) => toBook(uuid!, title!, authors, isbn!, published!, added!));
}

/** Whether these are the columns of a CSV catalog made by Calibre. */
export const isCalibreCatalog = (header: string[]) =>
  ['title', 'authors', 'uuid'].every((name) => header.includes(name));

export function booksFromCalibreCatalog([header = [], ...rows]: string[][]): CalibreBook[] {
  const names = header.map((h) => h.trim());
  return rows.map((row) => {
    const get = (name: string) => row[names.indexOf(name)] ?? '';
    return toBook(get('uuid').trim(), get('title'), get('authors').split(' & '), get('isbn'), get('pubdate'), get('timestamp'));
  });
}
