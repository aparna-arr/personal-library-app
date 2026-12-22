import { booksFromCalibreCatalog, booksFromCalibreDb, isCalibreCatalog } from './calibre';
import Papa from 'papaparse';
import { toIsbn13, toTimestamp, words } from './text';
import type { NewBook, Status } from './types';

export type Source = 'goodreads' | 'storygraph' | 'library' | 'calibre' | 'table' | 'text';
export type Table = string[][];

/** Books that share a shelf, so the person can say once whether they own them. */
export interface ShelfGroup {
  name: string;
  status: Status | 'skip';
  books: Omit<NewBook, 'status'>[];
}

export interface ImportDraft {
  source: Source;
  groups: ShelfGroup[];
  /** Rows with no title. */
  unreadable: number;
  /** For spreadsheets of unknown origin: which column holds what. */
  table?: { rows: Table; header: string[]; hasHeader: boolean; titleColumn: number; authorColumn: number };
}

const NAMES = {
  title: ['title', 'book title', 'book', 'name', 'book name', 'titles'],
  author: ['author', 'authors', 'author name', 'author s', 'writer', 'by', 'primary author', 'creator', 'creators', 'author s name'],
  isbn: ['isbn13', 'isbn 13', 'isbn', 'isbn uid', 'isbn10', 'isbn 10', 'ean', 'ean isbn13'],
  year: ['original publication year', 'year published', 'year', 'publication year', 'published', 'first published'],
  added: ['date added', 'added', 'added on', 'date acquired', 'date bought', 'purchase date'],
  firstName: ['author first name', 'author first', 'first name', 'author given name'],
  lastName: ['author last name', 'author last', 'last name', 'surname', 'author surname'],
  owned: ['owned', 'own', 'own it', 'i own it', 'do i own it', 'have', 'have it', 'in library', 'in my library'],
};

const key = (s: string) => words(s).join(' ');

function findColumns(header: string[], names: string[]): number[] {
  const keys = header.map(key);
  return names.map((n) => keys.indexOf(n)).filter((i) => i >= 0);
}

const first = (row: string[], columns: number[]) => {
  for (const c of columns) if (row[c]?.trim()) return row[c]!.trim();
  return '';
};

const toYear = (s: string) => {
  const y = Number(s.match(/-?\d{3,4}/)?.[0]);
  return y && y <= new Date().getFullYear() + 5 ? y : undefined;
};

/** "Le Guin, Ursula K." becomes "Ursula K. Le Guin". Lists of names are left alone. */
export function tidyAuthor(author: string): string {
  const s = author.replace(/\s+/g, ' ').trim();
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return s;
  const [last, given] = parts as [string, string];
  if (/^(jr|sr|ii|iii|iv|ph\.?d|m\.?d)\.?$/i.test(given)) return s;
  // Two full names means two authors.
  const twoAuthors = last.split(' ').length > 1 && given.split(' ').length > 1 && !/\b\p{L}\.?$/u.test(given);
  return twoAuthors ? s : `${given} ${last}`;
}

function readRows(rows: Table, columns: { title: number[]; author: number[]; isbn: number[]; year: number[]; added: number[] }, plain = false) {
  return rows.map((row) => {
    const author = first(row, columns.author);
    const isbn = columns.isbn.map((c) => toIsbn13(row[c])).find(Boolean);
    const addedAt = toTimestamp(first(row, columns.added));
    return {
      row,
      book: {
        title: first(row, columns.title).replace(/\s+/g, ' '),
        author: plain ? author.replace(/\s+/g, ' ') : tidyAuthor(author),
        ...(isbn && { isbn }),
        ...(toYear(first(row, columns.year)) !== undefined && { year: toYear(first(row, columns.year)) }),
        ...(addedAt && { addedAt }),
      },
    };
  });
}

export function parseCsv(text: string): Table {
  const { data } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { skipEmptyLines: 'greedy' });
  return data;
}

const SHELF_NAMES: Record<string, string> = {
  read: 'Read',
  'to-read': 'Want to read',
  'currently-reading': 'Reading now',
  'did-not-finish': 'Did not finish',
};
const shelfName = (s: string) => SHELF_NAMES[s] ?? s.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Skips a heading such as "My books 2026" above the row that names the columns. */
function fromHeader(rows: Table): Table {
  const at = rows.slice(0, 15).findIndex((row, i) => {
    const found = (names: string[]) => findColumns(row, names).length > 0;
    return found(NAMES.title) && (i === 0 || found(NAMES.author) || found(NAMES.isbn) || found(NAMES.lastName));
  });
  return at > 0 ? rows.slice(at) : rows;
}

const namesTitle = (rows: Table) => findColumns(fromHeader(rows)[0] ?? [], NAMES.title).length > 0;

/** Reads a spreadsheet file. Every sheet that names a title column is used. */
export function draftFromSheets(sheets: { name: string; rows: Table }[]): ImportDraft {
  const filled = sheets.filter((s) => s.rows.length);
  const lists = filled.filter((s) => namesTitle(s.rows) && fromHeader(s.rows).length > 1);
  if (lists.length < 2) return draftFromTable((lists[0] ?? filled[0])?.rows ?? []);
  const drafts = lists.map((s) => ({ name: s.name, draft: draftFromTable(s.rows) }));
  return {
    source: 'table',
    unreadable: drafts.reduce((n, d) => n + d.draft.unreadable, 0),
    groups: drafts.flatMap(({ name, draft }) =>
      draft.groups.map((g) => ({
        ...g,
        name: draft.groups.length > 1 ? `${name}: ${g.name}` : name,
        status: /wish|want|to.?(read|buy)|tbr/i.test(name) && g.name === 'All books' ? ('wanted' as const) : g.status,
      })),
    ),
  };
}

/** An import problem that is worth explaining to the person. */
export class ImportError extends Error {}

function calibreDraft(all: ShelfGroup['books']): ImportDraft {
  const books = all.filter((b) => b.title);
  return { source: 'calibre', unreadable: all.length - books.length, groups: nonEmpty([{ name: 'Calibre library', status: 'owned', books }]) };
}

/** Reads a table from any source. `choice` overrides the guessed columns. */
export function draftFromTable(rows: Table, choice?: { titleColumn: number; authorColumn: number }): ImportDraft {
  rows = fromHeader(rows);
  const header = rows[0] ?? [];
  const keys = header.map(key);
  const has = (name: string) => keys.includes(name);
  const columns = {
    title: findColumns(header, NAMES.title),
    author: findColumns(header, NAMES.author),
    isbn: findColumns(header, NAMES.isbn),
    year: findColumns(header, NAMES.year),
    added: findColumns(header, NAMES.added),
  };
  const at = (name: string) => keys.indexOf(name);

  if (isCalibreCatalog(header.map((h) => h.trim()))) return calibreDraft(booksFromCalibreCatalog(rows));
  if (has('title') && has('exclusive shelf')) {
    return shelved('goodreads', rows, columns, false, (row) => ({
      shelf: row[at('exclusive shelf')]?.trim() || 'read',
      owned: Number(row[at('owned copies')] ?? 0) > 0,
    }));
  }
  if (has('title') && has('read status')) {
    return shelved('storygraph', rows, columns, true, (row) => ({
      shelf: row[at('read status')]?.trim() || 'read',
      owned: /^(yes|true|1)$/i.test(row[at('owned')]?.trim() ?? ''),
    }));
  }
  if (has('title') && has('author') && has('library status')) {
    const { good, unreadable } = split(readRows(rows.slice(1), columns, true));
    const isWanted = (r: { row: string[] }) => /want/i.test(r.row[at('library status')] ?? '');
    return {
      source: 'library',
      unreadable,
      groups: nonEmpty([
        { name: 'Owned', status: 'owned', books: good.filter((r) => !isWanted(r)).map((r) => r.book) },
        { name: 'Want to read', status: 'wanted', books: good.filter(isWanted).map((r) => r.book) },
      ]),
    };
  }

  const hasHeader = columns.title.length > 0 || columns.author.length > 0;
  const titleColumn = choice?.titleColumn ?? columns.title[0] ?? (columns.author[0] === 0 ? 1 : 0);
  const width = Math.max(...rows.map((r) => r.length), 1);
  const authorColumn = choice?.authorColumn ?? columns.author[0] ?? findColumns(header, NAMES.lastName)[0] ?? (width > 1 ? (titleColumn === 0 ? 1 : 0) : -1);
  const read = readRows(hasHeader ? rows.slice(1) : rows, {
    ...columns,
    title: [titleColumn],
    author: authorColumn >= 0 ? [authorColumn] : [],
  });
  const { good, unreadable } = split(read);
  // Keep first and last names together when they have a column each.
  const [firstName] = findColumns(header, NAMES.firstName);
  const [lastName] = findColumns(header, NAMES.lastName);
  if (lastName !== undefined && !columns.author.length && !choice) {
    for (const r of good) r.book.author = [r.row[firstName ?? -1], r.row[lastName]].map((n) => n?.trim()).filter(Boolean).join(' ');
  }
  // A column that says which books are owned must not be ignored: "no" is not a book on the shelf.
  const [ownedColumn] = findColumns(header, NAMES.owned);
  const isOwned = (r: ReadRow) => ownedColumn === undefined || /^(y|yes|true|x|✓|✔|owned|[1-9]\d*)$/i.test(r.row[ownedColumn]?.trim() ?? '');
  const owned = good.filter(isOwned);
  const others = good.filter((r) => !isOwned(r));
  const books = (list: ReadRow[]) => list.map((r) => r.book);
  return {
    source: 'table',
    unreadable,
    groups: others.length
      ? nonEmpty([
          { name: 'Marked as owned', status: 'owned', books: books(owned) },
          { name: 'Not marked as owned', status: 'wanted', books: books(others) },
        ])
      : nonEmpty([{ name: 'All books', status: 'owned', books: books(good) }]),
    table: {
      rows,
      header: Array.from({ length: width }, (_, i) => (hasHeader && header[i]?.trim()) || `Column ${i + 1}`),
      hasHeader,
      titleColumn,
      authorColumn,
    },
  };
}

type ReadRow = ReturnType<typeof readRows>[number];

function split(read: ReadRow[]) {
  const good = read.filter((r) => r.book.title);
  return { good, unreadable: read.length - good.length };
}
const nonEmpty = (groups: ShelfGroup[]) => groups.filter((g) => g.books.length);

function shelved(
  source: Source,
  rows: Table,
  columns: Parameters<typeof readRows>[1],
  plainAuthor: boolean,
  place: (row: string[]) => { shelf: string; owned: boolean },
): ImportDraft {
  const { good, unreadable } = split(readRows(rows.slice(1), columns, plainAuthor));
  const owned: ShelfGroup = { name: 'Marked as owned', status: 'owned', books: [] };
  const shelves = new Map<string, ShelfGroup>();
  for (const { row, book } of good) {
    const { shelf, owned: isOwned } = place(row);
    if (isOwned) {
      owned.books.push(book);
      continue;
    }
    let group = shelves.get(shelf);
    if (!group) {
      group = { name: shelfName(shelf), status: shelf === 'to-read' ? 'wanted' : 'owned', books: [] };
      shelves.set(shelf, group);
    }
    group.books.push(book);
  }
  return { source, unreadable, groups: nonEmpty([owned, ...shelves.values()]) };
}

/** One book per line: "Title by Author", "Title - Author" or just a title. */
export function draftFromText(text: string): ImportDraft {
  const books: ShelfGroup['books'] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:[-*•·–]|\[[ x]?\]|\d{1,4}[.)])\s+/i, '')
      .replace(/\s+$/, '')
      .trim();
    if (!line) continue;
    const isbn = /^[\d\sXx-]{10,17}$/.test(line) ? toIsbn13(line) : undefined;
    if (isbn) {
      books.push({ title: `ISBN ${isbn}`, author: '', isbn });
      continue;
    }
    const parts =
      line.match(/^(.+?)\t+(.+)$/) ?? line.match(/^(.+)\s+by\s+(\p{Lu}.*)$/u) ?? line.match(/^(.+)\s+[-–—|]\s+(.+)$/);
    const unquote = (s: string) => s.trim().replace(/^["“”'*_]+|["“”*_,]+$/g, '').trim();
    const title = unquote(parts ? parts[1]! : line);
    if (title) books.push({ title, author: parts ? tidyAuthor(unquote(parts[2]!)) : '' });
  }
  return { source: 'text', unreadable: 0, groups: nonEmpty([{ name: 'All books', status: 'owned', books }]) };
}

/** Excel on Windows still saves CSV files in older encodings, which would garble "é". */
export function decodeText(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes.slice(0, 2));
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

async function draftFromCalibreDb(bytes: Uint8Array): Promise<ImportDraft> {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([import('sql.js'), import('sql.js/dist/sql-wasm-browser.wasm?url')]);
  const db = new (await initSqlJs({ locateFile: () => wasmUrl })).Database(bytes);
  try {
    return calibreDraft(booksFromCalibreDb(db));
  } catch {
    throw new ImportError('This database is not a Calibre library. Choose the file named metadata.db in your Calibre library folder.');
  } finally {
    db.close();
  }
}

export async function draftFromFile(file: File): Promise<ImportDraft> {
  const name = file.name.toLowerCase();
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const { default: readSheets } = await import('read-excel-file/browser');
    const text = (cell: unknown) => (cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? ''));
    return draftFromSheets(
      (await readSheets(file)).map(({ sheet, data }) => ({
        name: sheet,
        rows: data.map((row) => row.map(text)).filter((row) => row.some((cell) => cell.trim())),
      })),
    );
  }
  if (name.endsWith('.xls') || (head[0] === 0xd0 && head[1] === 0xcf)) {
    throw new ImportError('This is an older Excel file (.xls). Open it in Excel, save it as .xlsx or .csv, and try again.');
  }
  if (String.fromCharCode(...head) === 'SQLi') return draftFromCalibreDb(new Uint8Array(await file.arrayBuffer()));
  const text = decodeText(await file.arrayBuffer());
  if (/\.(csv|tsv)$/.test(name) || /^\uFEFF?"?(book id|title|authors?|author_sort)"?[,;\t]/i.test(text)) return draftFromTable(parseCsv(text));
  return draftFromText(text);
}

/** A copy of the library that this app, Excel and other book apps can read. */
export function toCsv(books: { title: string; author: string; isbn?: string; year?: number; status: Status; addedAt?: string }[]): string {
  return Papa.unparse(
    {
      fields: ['Title', 'Author', 'ISBN13', 'Year', 'Library Status', 'Date Added'],
      data: books.map((b) => [b.title, b.author, b.isbn ?? '', b.year ?? '', b.status === 'owned' ? 'Owned' : 'Want to read', b.addedAt ?? '']),
    },
    { escapeFormulae: true },
  );
}
