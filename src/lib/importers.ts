import { DuplicateFinder } from './match';
import { readWorkbook, type SheetRows } from './spreadsheet';
import { readXls, XlsError } from './xls';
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
  /** Rows that hold details but no title. */
  unreadable: number;
  /** For spreadsheets of unknown origin: which column holds what. */
  table?: { rows: Table; hiddenRows: Table; header: string[]; hasHeader: boolean; titleColumn: number; authorColumn: number };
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

const MAYBE_TITLE = /\b(titles?|titel|titulo|titolo|titre)\b/;
const NOT_TITLE = /\b(series|original|sub|alternate|other|sort)\b/;
const MAYBE_AUTHOR = /\b(authors?|writers?|autore?|auteur)\b/;
const NOT_AUTHOR = /\b(additional|other|sort|l f|id|note|notes|first|last|given|surname|gender|nationality|country)\b/;

/** Finds the title and author columns, also when they are called "Title of Book" or "Author Name(s)". */
function findNamed(header: string[], kind: 'title' | 'author'): number[] {
  const exact = findColumns(header, NAMES[kind]);
  if (exact.length) return exact;
  const [maybe, not] = kind === 'title' ? [MAYBE_TITLE, NOT_TITLE] : [MAYBE_AUTHOR, NOT_AUTHOR];
  const close = header.map(key).findIndex((k) => maybe.test(k) && !not.test(k) && k.split(' ').length <= 5);
  return close >= 0 ? [close] : [];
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

const DELIMITERS = [',', ';', '\t', '|'];

/** Reads a CSV file, including files where titles with commas were not put in quotes. */
export function parseCsv(text: string): Table {
  const clean = text.replace(/^\uFEFF/, '').replace(/^sep=(.)\r?\n/i, '');
  const read = (delimiter: string, preview = 0) => Papa.parse<string[]>(clean, { delimiter, preview, skipEmptyLines: 'greedy' }).data;
  // Let the column names decide what separates the columns, because titles may hold commas and semicolons.
  const known = (row: string[]) => (findNamed(row, 'title').length ? 1 : 0) + row.filter((c) => key(c)).length * (findNamed(row, 'title').length || findNamed(row, 'author').length ? 1 : 0);
  const scores = DELIMITERS.map((d) => ({ d, score: Math.max(0, ...read(d, 15).map(known)) })).sort((a, b) => b.score - a.score);
  const rows = scores[0]!.score > 0 ? read(scores[0]!.d) : read('');
  const delimiter = scores[0]!.score > 0 ? scores[0]!.d : ',';

  const at = headerRow(rows);
  if (at < 0) {
    // Lines of different lengths with a space after every comma are sentences, not columns.
    const sentences = new Set(rows.map((r) => r.length)).size > 1 && rows.every((r) => r.slice(1).every((c) => /^\s/.test(c)));
    return sentences ? rows.map((r) => [r.join(delimiter)]) : rows;
  }
  const width = rows[at]!.length;
  const title = findNamed(rows[at]!, 'title')[0] ?? 0;
  return rows.map((row, i) => (i > at && row.length > width ? rejoin(row, width, title, delimiter) : row));
}

/** Puts a row that has too many cells back together. */
function rejoin(row: string[], width: number, title: number, delimiter: string): string[] {
  const cells = [...row];
  while (cells.length > width && !cells.at(-1)!.trim()) cells.pop();
  // A comma inside a text is followed by a space. A comma between columns usually is not.
  const spaced = cells.filter((c, i) => i > 0 && /^\s+\S/.test(c)).length;
  if (spaced === cells.length - width) {
    for (let i = cells.length - 1; i > 0; i--) if (/^\s+\S/.test(cells[i]!)) cells.splice(i - 1, 2, cells[i - 1]! + delimiter + cells[i]!);
  }
  const extra = cells.length - width;
  if (extra > 0) cells.splice(title, extra + 1, cells.slice(title, title + extra + 1).join(delimiter));
  return cells;
}

const SHELF_NAMES: Record<string, string> = {
  read: 'Read',
  'to-read': 'Want to read',
  'currently-reading': 'Reading now',
  'did-not-finish': 'Did not finish',
};
const shelfName = (s: string) => SHELF_NAMES[s] ?? s.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

const hasMore = (row: string[]) => findNamed(row, 'author').length > 0 || findColumns(row, [...NAMES.isbn, ...NAMES.lastName]).length > 0;

/** The row that names the columns, which may be below a heading such as "My books 2026". */
function headerRow(rows: Table): number {
  const top = rows.slice(0, 15);
  const named = top.findIndex((row) => findNamed(row, 'title').length && hasMore(row));
  if (named >= 0) return named;
  const titleOnly = top.findIndex((row) => findColumns(row, ['title', 'book title', 'titles']).length);
  if (titleOnly >= 0) return titleOnly;
  return findNamed(top[0] ?? [], 'title').length || findNamed(top[0] ?? [], 'author').length ? 0 : -1;
}

/** Whether plain text is really a table: it names a title and an author column, or is one column called "Title". */
const isTable = (rows: Table) => listsBooks(rows) === 2 || (listsBooks(rows) === 1 && /^(book )?titles?$/.test(key(rows[0]?.[0] ?? '')));

/** How sure it is that a sheet lists books: 2 with a title and an author or ISBN, 1 with only a title. */
function listsBooks(rows: Table): 0 | 1 | 2 {
  const at = headerRow(rows);
  const header = rows[at];
  if (!header || rows.length <= at + 1 || !findNamed(header, 'title').length) return 0;
  return hasMore(header) ? 2 : 1;
}

/** Reads a spreadsheet file. Only sheets that list books are used, and a book on two sheets counts once. */
export function draftFromSheets(sheets: SheetRows[]): ImportDraft {
  const filled = sheets.filter((s) => s.rows.length);
  // A sheet of names and numbers next to a real book list is not a book list.
  const best = Math.max(0, ...filled.map((s) => listsBooks(s.rows)));
  const lists = best ? filled.filter((s) => listsBooks(s.rows) === best) : filled.filter((s) => !s.hidden).slice(0, 1);
  if (lists.length < 2) return draftFromTable(lists[0]?.rows ?? [], undefined, lists[0]?.hiddenRows);

  const seen = new DuplicateFinder();
  const drafts = [...lists.filter((s) => !s.hidden), ...lists.filter((s) => s.hidden)].map((s) => ({ ...s, draft: draftFromTable(s.rows, undefined, s.hiddenRows) }));
  return {
    source: 'table',
    unreadable: drafts.reduce((n, s) => n + s.draft.unreadable, 0),
    groups: nonEmpty(
      drafts.flatMap(({ name, hidden, draft }) => {
        const groups = draft.groups.map((g): ShelfGroup => ({
          name: `${hidden ? 'Hidden sheet: ' : ''}${name}${g.name === 'All books' ? '' : `: ${g.name}`}`,
          status: hidden ? 'skip' : /wish|want|to.?(read|buy)|tbr/i.test(name) && g.name === 'All books' ? 'wanted' : g.status,
          books: g.books.filter((b) => !seen.find(b)),
        }));
        for (const g of groups) if (g.status !== 'skip') g.books.forEach((b) => seen.add(b));
        return groups;
      }),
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
export function draftFromTable(rows: Table, choice?: { titleColumn: number; authorColumn: number }, hiddenRows: Table = []): ImportDraft {
  const headerAt = headerRow(rows);
  rows = rows.slice(Math.max(headerAt, 0));
  const header = rows[0] ?? [];
  const keys = header.map(key);
  const has = (name: string) => keys.includes(name);
  const columns = {
    title: findNamed(header, 'title'),
    author: findNamed(header, 'author'),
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

  const hasHeader = headerAt >= 0;
  const width = Math.max(...rows.map((r) => r.length), 1);
  const body = hasHeader ? rows.slice(1) : rows;
  // One column can hold both, as in "Title / Author".
  const combined = !choice && columns.title.length === 1 && columns.author[0] === columns.title[0];
  const guess = columnsWithNames(body, width);
  const titleColumn = choice?.titleColumn ?? columns.title[0] ?? guess.find((c) => c !== columns.author[0]) ?? 0;
  const authorColumn = combined
    ? -1
    : (choice?.authorColumn ?? columns.author[0] ?? findColumns(header, NAMES.lastName)[0] ?? (hasHeader ? undefined : guess.find((c) => c !== titleColumn)) ?? -1);
  const used = { ...columns, title: [titleColumn], author: authorColumn >= 0 ? [authorColumn] : [] };
  const readAll = (list: Table) => {
    const read = readRows(list, used);
    if (combined) for (const r of read) Object.assign(r.book, bookFromLine(r.book.title, true));
    return read;
  };
  const { good, notBooks, unreadable } = sortOut(readAll(body), hasHeader ? header : [], titleColumn, authorColumn);
  const hidden = split(readAll(hiddenRows)).good;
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
  // Left out unless the person says otherwise, but always shown.
  const doubtful: ShelfGroup[] = [
    { name: 'Rows that may not be books', status: 'skip', books: books(notBooks) },
    { name: 'Rows hidden in the file', status: 'skip', books: books(hidden) },
  ];
  return {
    source: 'table',
    unreadable,
    groups: others.length
      ? nonEmpty([
          { name: 'Marked as owned', status: 'owned', books: books(owned) },
          { name: 'Not marked as owned', status: 'wanted', books: books(others) },
          ...doubtful,
        ])
      : nonEmpty([{ name: 'All books', status: 'owned', books: books(good) }, ...doubtful]),
    table: {
      rows,
      hiddenRows,
      header: Array.from({ length: width }, (_, i) => (hasHeader && header[i]?.trim()) || `Column ${i + 1}`),
      hasHeader,
      titleColumn,
      authorColumn,
    },
  };
}

type ReadRow = ReturnType<typeof readRows>[number];

const filledCells = (row: string[]) => row.filter((c) => c.trim() && c.trim() !== '0').length;

function split(read: ReadRow[]) {
  const good = read.filter((r) => r.book.title);
  // A row that holds only a number or a formula result is an empty line, not a problem to report.
  return { good, unreadable: read.filter((r) => !r.book.title && filledCells(r.row) > 1).length };
}

/** Columns that hold words, not numbers, and that differ from row to row. */
function columnsWithNames(rows: Table, width: number): number[] {
  return Array.from({ length: width }, (_, i) => i).filter((i) => {
    const cells = rows.map((r) => r[i]?.trim() ?? '').filter(Boolean);
    return cells.length >= rows.length / 2 && cells.filter((c) => /\p{L}/u.test(c)).length >= cells.length * 0.6 && new Set(cells).size >= cells.length / 2;
  });
}

/** Separates books from what else people keep in a list: section headings, totals and repeated column names. */
function sortOut(read: ReadRow[], header: string[], titleColumn: number, authorColumn: number) {
  const cell = (r: ReadRow, column: number) => key(r.row[column] ?? '');
  const rows: ReadRow[] = [];
  let author = '';
  let unused = 0;
  let used = true;
  for (const r of read) {
    if (header.length && cell(r, titleColumn) === key(header[titleColumn] ?? '') && cell(r, authorColumn) === key(header[authorColumn] ?? '')) continue;
    if (r.book.title === '0') r.book.title = '';
    // An author on a line of their own, with their books below.
    if (r.book.author && !r.book.title && filledCells(r.row) === 1) {
      if (!used) unused++;
      author = r.book.author;
      used = false;
      continue;
    }
    if (r.book.author && r.book.title) author = '';
    else if (r.book.title && author) {
      r.book.author = author;
      used = true;
    }
    rows.push(r);
  }
  if (!used) unused++;
  const { good, unreadable } = split(rows);
  const isTotal = (r: ReadRow) =>
    /^((grand |sub ?)?totals?|count|(number|count) of books)\b[^a-z]*(books?|titles?)?[^a-z]*$/i.test(r.book.title) && !/\p{L}/u.test(r.book.author);
  // Where nearly every row has an author, a line with only a title is a heading such as "FICTION".
  const alone = good.filter((r) => !r.book.author && filledCells(r.row) === 1);
  const headings = new Set(authorColumn >= 0 && alone.length <= good.length * 0.3 ? alone : []);
  const isBook = (r: ReadRow) => !isTotal(r) && !headings.has(r);
  return { good: good.filter(isBook), notBooks: good.filter((r) => !isBook(r)), unreadable: unreadable + unused };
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

/** Reads "Title by Author", "Title - Author", an ISBN or just a title. */
function bookFromLine(raw: string, commas = false): ShelfGroup['books'][number] | undefined {
  const line = raw
    .replace(/^\s*(?:[-*•·–]|\[[ x]?\]|\d{1,4}[.)])\s+/i, '')
    .replace(/\s+$/, '')
    .trim();
  if (!line) return undefined;
  const isbn = /^[\d\sXx-]{10,17}$/.test(line) ? toIsbn13(line) : undefined;
  if (isbn) return { title: `ISBN ${isbn}`, author: '', isbn };
  const parts =
    line.match(/^(.+?)\t+(.+)$/) ?? line.match(/^(.+)\s+by\s+(\p{Lu}.*)$/u) ?? line.match(/^(.+)\s+[-–—|/]\s+(.+)$/) ??
    // Only where a column is known to hold both, because many titles have commas.
    (commas ? line.match(/^(.+),\s+((?:\p{Lu}[\p{L}.'’-]*\s*){2,4})$/u) : null);
  const unquote = (s: string) => s.trim().replace(/^["“”'*_]+|["“”*_,]+$/g, '').trim();
  const title = unquote(parts ? parts[1]! : line);
  return title ? { title, author: parts ? tidyAuthor(unquote(parts[2]!)) : '' } : undefined;
}

/** One book per line. */
export function draftFromText(text: string): ImportDraft {
  const books = text.split(/\r?\n/).flatMap((line) => bookFromLine(line) ?? []);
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

const XLS_PROBLEMS = {
  password: 'This Excel file has a password. Save a copy without one and import that.',
  'too-old': 'This file was made by a very old version of Excel. Open it in Excel, save it as an Excel Workbook (.xlsx), and try again.',
  'not-excel': 'This is not an Excel file. Choose an Excel, CSV or text file.',
};

export async function draftFromFile(file: File): Promise<ImportDraft> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const start = String.fromCharCode(...bytes.slice(0, 4));
  if (start === 'SQLi') return draftFromCalibreDb(bytes);
  if (start === 'PK\x03\x04') return draftFromSheets(await readWorkbook(file));
  if (start === '\xd0\xcf\x11\xe0') {
    try {
      return draftFromSheets(readXls(bytes));
    } catch (e) {
      if (e instanceof XlsError) throw new ImportError(XLS_PROBLEMS[e.reason]);
      throw e;
    }
  }
  const text = decodeText(bytes.buffer);
  if (start === '%PDF' || text.includes('\0')) throw new ImportError('This kind of file cannot be imported. Choose an Excel, CSV or text file.');
  // Some websites offer a web page or XML under an Excel name.
  if (/^\s*</.test(text)) {
    const table = tableFromMarkup(text);
    if (table.length) return draftFromTable(table);
    throw new ImportError('This is a web page, not a list of books. Choose an Excel, CSV or text file.');
  }
  // Phones do not always pass on the ending of a file name, so look at the content too.
  const table = parseCsv(text);
  if (headerRow(table) < 0 && table.every((row) => row.length === 1)) return draftFromText(table.map((row) => row[0]).join('\n'));
  return /\.(csv|tsv|xls)$/i.test(file.name) || isTable(table) ? draftFromTable(table) : draftFromText(text);
}

/** Reads text that was typed or pasted, which may be copied from a spreadsheet. */
export function draftFromPaste(text: string): ImportDraft {
  const table = parseCsv(text);
  return isTable(table) ? draftFromTable(table) : draftFromText(text);
}

/** Reads the largest table of a web page, or of a workbook saved as XML. */
function tableFromMarkup(text: string): Table {
  const isXml = /<\w*:?Workbook/.test(text);
  const page = new DOMParser().parseFromString(text, isXml ? 'application/xml' : 'text/html');
  const tables = [...page.getElementsByTagNameNS('*', isXml ? 'Table' : 'table')].map((table) =>
    [...table.getElementsByTagNameNS('*', isXml ? 'Row' : 'tr')]
      .map((row) => [...row.children].map((cell) => cell.textContent?.replace(/\s+/g, ' ').trim() ?? ''))
      .filter((row) => row.some(Boolean)),
  );
  return tables.sort((a, b) => b.length - a.length)[0] ?? [];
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
