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
  /** Books whose details changed in Calibre since the last import. */
  updated: Book[];
  /** Books that only gained background details: their link to Calibre, or an earlier date added. */
  linked: Book[];
  skipped: number;
}

const DETAILS = ['title', 'author', 'isbn', 'year'] as const;

/** Takes over what changed in Calibre, but keeps details that were edited in this app. */
function updateFromCalibre(book: Book, link: NonNullable<Book['calibre']>): { book: Book; changed: boolean } {
  const before = book.calibre!.seen;
  const next: Book = { ...book, calibre: link };
  let changed = false;
  for (const field of DETAILS) {
    if (link.seen[field] === before[field] || book[field] !== before[field]) continue;
    if (link.seen[field] === undefined) delete next[field];
    else Object.assign(next, { [field]: link.seen[field] });
    changed = true;
  }
  // The cover was looked up for the old title.
  if (next.title !== book.title) delete next.coverId;
  return { book: next, changed };
}

/** Decides what adding a list of books changes, without duplicating any. */
export function planAdd(existing: Book[], incoming: NewBook[]): AddResult {
  const finder = new DuplicateFinder<Book>(existing);
  const inCalibre = new Map(existing.flatMap((b) => (b.calibre ? [[b.calibre.id, b] as const] : [])));
  const now = new Date().toISOString();
  const added = new Map<string, Book>();
  const changes = new Map<string, { book: Book; kind: 'promoted' | 'updated' | 'linked' }>();
  let skipped = 0;

  for (const item of incoming) {
    const match = (item.calibre && inCalibre.get(item.calibre.id)) ?? finder.find(item);
    if (!match) {
      const book: Book = { ...item, id: crypto.randomUUID(), addedAt: item.addedAt ?? now };
      finder.add(book);
      added.set(book.id, book);
      continue;
    }
    if (added.has(match.id)) {
      if (item.status === 'owned') match.status = 'owned';
      skipped++;
      continue;
    }

    const earlier = changes.get(match.id);
    let book = earlier?.book ?? match;
    let kind = earlier?.kind;
    if (item.calibre && !book.calibre) {
      book = { ...book, calibre: item.calibre };
      kind ??= 'linked';
    } else if (item.calibre && book.calibre?.id === item.calibre.id) {
      const update = updateFromCalibre(book, item.calibre);
      if (update.changed) {
        book = update.book;
        kind = kind === 'promoted' ? kind : 'updated';
      } else if (DETAILS.some((f) => book.calibre!.seen[f] !== item.calibre!.seen[f])) {
        book = update.book;
        kind ??= 'linked';
      }
    }
    // An earlier import may not have known when the book was added.
    if (item.addedAt && item.addedAt < book.addedAt && item.status === book.status) {
      book = { ...book, addedAt: item.addedAt };
      kind ??= 'linked';
    }
    if (item.also && !book.also) {
      book = { ...book, also: item.also };
      kind ??= 'linked';
    }
    if (book.status === 'wanted' && item.status === 'owned') {
      book = {
        ...book,
        isbn: book.isbn ?? item.isbn,
        coverId: book.coverId ?? item.coverId,
        year: book.year ?? item.year,
        author: book.author || item.author,
        status: 'owned',
      };
      kind = 'promoted';
    }
    if (kind) changes.set(match.id, { book, kind });
    if (kind === earlier?.kind || kind === 'linked') skipped++;
  }

  const of = (kind: string) => [...changes.values()].filter((c) => c.kind === kind).map((c) => c.book);
  return { added: [...added.values()], promoted: of('promoted'), updated: of('updated'), linked: of('linked'), skipped };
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

  get = (id: string) => this.db.get('books', id);

  async add(incoming: NewBook[]): Promise<AddResult> {
    const plan = planAdd(await this.all(), incoming);
    await this.put([...plan.added, ...plan.promoted, ...plan.updated, ...plan.linked]);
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
