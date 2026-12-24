import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DuplicateFinder } from './match';
import type { Book, NewBook } from './types';

interface Schema extends DBSchema {
  books: { key: string; value: Book };
}

export interface AddResult {
  added: Book[];
  /** Books that were in the library but not owned, and are now owned. */
  promoted: Book[];
  /** Books that were owned and are now only read. */
  demoted: Book[];
  /** Books whose details changed in Calibre since the last import. */
  updated: Book[];
  /** Books that only gained background details: their link to Calibre, or an earlier date added. */
  linked: Book[];
  skipped: number;
  /** What became of each incoming book that was not added, in the order given. */
  matches: (Match | undefined)[];
  /** For each incoming book that was added: one earlier in the same list with a longer or shorter title. */
  alike: (Book | undefined)[];
}

export interface Match {
  /** `maybe` was not added, because it may be the same as `book`. `repeat` is in the incoming list twice. */
  how: 'same' | 'maybe' | 'repeat';
  book: Book;
}

export interface AddOptions {
  /** The books come from a file or a list, not one by one from the person. */
  bulk?: boolean;
  /** The books come from a backup, where books that look alike are there on purpose. */
  backup?: boolean;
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
export function planAdd(existing: Book[], incoming: NewBook[], { bulk = false, backup = false }: AddOptions = {}): AddResult {
  const mine = new DuplicateFinder<Book>(existing);
  const fresh = new DuplicateFinder<Book>();
  const inCalibre = new Map(existing.flatMap((b) => (b.calibre ? [[b.calibre.id, b] as const] : [])));
  const now = new Date().toISOString();
  const added = new Map<string, Book>();
  const changes = new Map<string, { book: Book; kind: 'promoted' | 'demoted' | 'updated' | 'linked' }>();
  const matches: AddResult['matches'] = [];
  const alike: AddResult['alike'] = [];
  let skipped = 0;
  /** In a backup, two copies of a book stand for two copies in the library. */
  const used = new Set<Book>();
  // Two entries in Calibre are two books, however alike they look.
  const apart = (item: NewBook, b: Book | undefined) => (item.calibre && b?.calibre && b.calibre.id !== item.calibre.id ? undefined : b);

  for (const { separate, notOwned, ...item } of incoming) {
    alike.push(undefined);
    const known = item.calibre && inCalibre.get(item.calibre.id);
    const match = known ?? (separate ? undefined : (apart(item, mine.find(item, backup ? used : undefined)) ?? apart(item, fresh.find(item))));
    if (!match) {
      const maybe = bulk && !backup && !separate ? apart(item, mine.findMaybe(item)) : undefined;
      if (maybe && (maybe.status === 'owned' || item.status !== 'owned')) {
        matches.push({ how: 'maybe', book: maybe });
        skipped++;
        continue;
      }
      const book: Book = { ...item, id: crypto.randomUUID(), addedAt: item.addedAt ?? now, ...(!bulk && { statusChosen: true as const }) };
      if (bulk && !backup && !separate) alike[alike.length - 1] = apart(item, fresh.findMaybe(item));
      if (!separate && !backup) fresh.add(book);
      added.set(book.id, book);
      matches.push(undefined);
      continue;
    }
    if (added.has(match.id)) {
      if (item.status === 'owned') match.status = 'owned';
      match.author ||= item.author;
      if (!match.isbn && item.isbn) match.isbn = item.isbn;
      matches.push({ how: 'repeat', book: match });
      skipped++;
      continue;
    }
    matches.push({ how: 'same', book: match });

    const earlier = changes.get(match.id);
    let book = match;
    let kind = earlier?.kind;
    if (item.calibre && !book.calibre) {
      book = { ...book, calibre: item.calibre };
      kind ??= 'linked';
    } else if (item.calibre && book.calibre?.id === item.calibre.id) {
      const update = updateFromCalibre(book, item.calibre);
      if (update.changed) {
        book = update.book;
        kind = kind === 'promoted' || kind === 'demoted' ? kind : 'updated';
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
    // Details that were missing, such as the author of a book that had only a title.
    const missing = { ...(!book.author && item.author && { author: item.author }), ...(!book.isbn && item.isbn && { isbn: item.isbn }), ...(!book.year && item.year && { year: item.year }) };
    if (Object.keys(missing).length && !item.calibre) {
      book = { ...book, ...missing };
      if (missing.author) delete book.authorLookup;
      kind ??= 'linked';
    }
    if (notOwned && book.status === 'owned') {
      book = { ...book, status: 'read' };
      kind = 'demoted';
    }
    // A wanted book that is now read, or a change the person makes in the app.
    const moved = book.status !== item.status && item.status !== 'owned' && (bulk ? book.status === 'wanted' && !book.statusChosen && !backup : book.status !== 'owned');
    if (moved) {
      book = { ...book, status: item.status, ...(!bulk && { statusChosen: true as const }) };
      kind ??= 'updated';
    }
    if (book.status !== 'owned' && item.status === 'owned' && !(bulk && book.statusChosen)) {
      book = {
        ...book,
        ...(!book.coverId && item.coverId && { coverId: item.coverId }),
        status: 'owned',
      };
      kind = 'promoted';
    }
    used.add(book);
    if (kind) {
      changes.set(match.id, { book, kind });
      mine.replace(match, book);
      if (book.calibre) inCalibre.set(book.calibre.id, book);
    }
    if (kind === earlier?.kind || kind === 'linked') skipped++;
  }

  const of = (kind: string) => [...changes.values()].filter((c) => c.kind === kind).map((c) => c.book);
  return { added: [...added.values()], promoted: of('promoted'), demoted: of('demoted'), updated: of('updated'), linked: of('linked'), skipped, matches, alike };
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

  /** One at a time, so that two quick taps cannot add a book twice. */
  private queue: Promise<unknown> = Promise.resolve();

  add(incoming: NewBook[], options?: AddOptions): Promise<AddResult> {
    const next = this.queue.then(async () => {
      const plan = planAdd(await this.all(), incoming, options);
      await this.put([...plan.added, ...plan.promoted, ...plan.demoted, ...plan.updated, ...plan.linked]);
      return plan;
    });
    this.queue = next.catch(() => {});
    return next;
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
