import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DuplicateFinder } from './match';
import type { Book, NewBook } from './types';

interface Schema extends DBSchema {
  books: { key: string; value: Book };
}

export interface AddResult {
  added: Book[];
  /** Books that were on the wanted list and are now owned. */
  promoted: Book[];
  skipped: number;
}

/** Decides what adding a list of books changes, without duplicating any. */
export function planAdd(existing: Book[], incoming: NewBook[]): AddResult {
  const finder = new DuplicateFinder<Book>(existing);
  const result: AddResult = { added: [], promoted: [], skipped: 0 };
  const now = new Date().toISOString();
  const fresh = new Set<Book>();
  for (const item of incoming) {
    const match = finder.find(item);
    if (!match) {
      const book: Book = { ...item, id: crypto.randomUUID(), addedAt: now };
      finder.add(book);
      fresh.add(book);
      result.added.push(book);
    } else if (match.status === 'wanted' && item.status === 'owned') {
      if (fresh.has(match)) {
        match.status = 'owned';
        result.skipped++;
        continue;
      }
      const book: Book = {
        ...match,
        isbn: match.isbn ?? item.isbn,
        coverId: match.coverId ?? item.coverId,
        year: match.year ?? item.year,
        author: match.author || item.author,
        status: 'owned',
      };
      if (result.promoted.some((b) => b.id === book.id)) result.skipped++;
      else result.promoted.push(book);
    } else {
      result.skipped++;
    }
  }
  return result;
}

export class LibraryStore {
  private constructor(private db: IDBPDatabase<Schema>) {}

  static async open(name = 'personal-library') {
    const db = await openDB<Schema>(name, 1, {
      upgrade: (d) => void d.createObjectStore('books', { keyPath: 'id' }),
    });
    return new LibraryStore(db);
  }

  all = () => this.db.getAll('books');

  async add(incoming: NewBook[]): Promise<AddResult> {
    const plan = planAdd(await this.all(), incoming);
    await this.put([...plan.added, ...plan.promoted]);
    return plan;
  }

  async put(books: Book[]) {
    const tx = this.db.transaction('books', 'readwrite');
    await Promise.all([...books.map((b) => tx.store.put(b)), tx.done]);
  }

  async remove(ids: string[]) {
    const tx = this.db.transaction('books', 'readwrite');
    await Promise.all([...ids.map((id) => tx.store.delete(id)), tx.done]);
  }
}
