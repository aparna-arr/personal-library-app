import { DuplicateFinder } from './match';
import { readWorkbook, type SheetRows } from './spreadsheet';
import { readXls, XlsError } from './xls';
import { booksFromCalibreCatalog, booksFromCalibreDb, isCalibreCatalog } from './calibre';
import Papa from 'papaparse';
import { toIsbn13, toTimestamp, undate, words, looksLikeName } from './text';
import type { Book, NewBook, Status } from './types';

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
  title: ['title', 'book title', 'book', 'name', 'book name', 'titles', 'books', '书名', '書名', 'タイトル', 'название', 'название книги', 'книга'],
  author: ['author', 'authors', 'author name', 'author s', 'writer', 'by', 'primary author', 'written by', 'book author', 'creator', 'creators', 'author s name', '作者', '著者', 'автор', 'авторы'],
  isbn: ['isbn13', 'isbn 13', 'isbn', 'isbn uid', 'isbn10', 'isbn 10', 'ean', 'ean isbn13'],
  year: ['original publication year', 'year published', 'year', 'publication year', 'published', 'first published'],
  also: ['additional authors', 'co authors', 'coauthors', 'other authors'],
  series: ['series', 'series name', 'series title'],
  volume: ['vol', 'volume', 'vol no', 'volume number', 'series index', 'series number', 'number in series', 'book number', 'issue', 'issue number'],
  status: ['status', 'state', 'shelf', 'list', 'own status', 'ownership', 'reading status', 'read status', 'collections'],
  wanted: ['wishlist', 'wish list', 'want', 'wanted', 'want to read', 'to read', 'to buy', 'tbr'],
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

/** What people write in a column such as "Owned" or "Wishlist". Anything else, such as "Kindle" or "2 copies", means yes. */
const NO = /^(|n|no|not?\b.*|none|never|n\/?a|false|0|nein|nicht\b.*|non|wish.*|want.*|to.?(buy|get|read)|sold|gone|gave.*|given.*|donated|borrowed.*|library.*|(on )?loan.*|lost|unowned|[-–—✗✘x]?\s*\?|[-–—✗✘])$/i;
const saysYes = (cell: string | undefined) => !NO.test(cell?.trim() ?? '');

/** "Le Guin, Ursula K." becomes "Ursula K. Le Guin". Lists of names are left alone. */
export function tidyAuthor(author: string): string {
  const s = author.replace(/\s+/g, ' ').trim();
  // Several people in one cell: "Pratchett, Terry; Gaiman, Neil".
  if (/;|\s[&/|]\s/.test(s)) return s.split(/;|\s[&/|]\s/).map((p) => tidyAuthor(p)).filter(Boolean).join(', ');
  const parts = s.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return s;
  const [last, given] = parts as [string, string];
  if (/^(jr|sr|ii|iii|iv|ph\.?d|m\.?d)\.?$/i.test(given)) return s;
  // Two full names means two authors.
  const twoAuthors = last.split(' ').length > 1 && given.split(' ').length > 1 && !/\b\p{L}\.?$/u.test(given);
  return twoAuthors ? s : `${given} ${last}`;
}

function readRows(rows: Table, columns: { title: number[]; author: number[]; isbn: number[]; year: number[]; added: number[]; also?: number[] }, plain = false) {
  return rows.map((row) => {
    const author = first(row, columns.author);
    const isbn = columns.isbn.map((c) => toIsbn13(row[c])).find(Boolean);
    const also = first(row, columns.also ?? []).replace(/\s+/g, ' ');
    const addedAt = toTimestamp(first(row, columns.added));
    return {
      row,
      book: {
        title: plain ? first(row, columns.title).replace(/\s+/g, ' ') : undate(first(row, columns.title).replace(/\s+/g, ' ')),
        author: plain ? author.replace(/\s+/g, ' ') : tidyAuthor(author),
        ...(isbn && { isbn }),
        ...(toYear(first(row, columns.year)) !== undefined && { year: toYear(first(row, columns.year)) }),
        ...(addedAt && { addedAt }),
        ...(also && { also }),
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

const OWNED_SHELF = /^(i-)?own(ed)?(-|$)|^(my|home|personal)-(library|shelf|shelves|books|bookcase)$/i;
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
  const titleOnly = top.findIndex((row) => findColumns(row, ['title', 'book title', 'titles']).length || (filledCells(row) === 1 && findColumns(row, NAMES.isbn).length));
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
  const best = Math.max(0, ...filled.map((s) => listsBooks(s.rows)));
  /** Sheets that surely list books. Any others are shown too, but left out until the person says otherwise. */
  const isList = (s: SheetRows) =>
    listsBooks(s.rows) === 2 || isTable(s.rows) || (headerRow(s.rows) < 0 ? !best || guessColumns(s.rows).named : best === 1 && listsBooks(s.rows) === 1);
  const lists = filled.filter((s) => !s.hidden && isList(s));
  if (filled.length < 2) return draftFromTable(filled[0]?.rows ?? [], undefined, filled[0]?.hiddenRows);

  const seen = new DuplicateFinder();
  const others = filled.filter((s) => !lists.includes(s) && (!s.hidden || isList(s)));
  const drafts = [...lists, ...others].map((s) => ({ ...s, draft: draftFromTable(s.rows, undefined, s.hiddenRows) }));
  if (drafts.length === 1) return drafts[0]!.draft;
  return {
    source: 'table',
    unreadable: drafts.reduce((n, s) => n + s.draft.unreadable, 0),
    groups: nonEmpty(
      drafts.flatMap(({ name, hidden, draft }) => {
        const groups = draft.groups.map((g): ShelfGroup => ({
          name: `${hidden ? 'Hidden sheet: ' : lists.some((s) => s.name === name) ? '' : 'Sheet that may not list books: '}${name}${g.name === 'All books' ? '' : `: ${g.name}`}`,
          status: hidden || !lists.some((s) => s.name === name) ? 'skip' : g.name !== 'All books' ? g.status : /wish|want|to.?(read|buy)|tbr/i.test(name) ? 'wanted' : /^(books? )?(i( have|'ve)? )?(read|finished)\b/i.test(name.trim()) ? 'read' : g.status,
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
  rows = inOneTable(rows);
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
    also: findColumns(header, NAMES.also),
  };
  const at = (name: string) => keys.indexOf(name);

  if (isCalibreCatalog(header.map((h) => h.trim()))) return calibreDraft(booksFromCalibreCatalog(rows));
  if (has('title') && has('exclusive shelf')) {
    return shelved('goodreads', rows, columns, false, (row) => ({
      shelf: row[at('exclusive shelf')]?.trim() || 'read',
      owned: Number(row[at('owned copies')] ?? 0) > 0 || (row[at('bookshelves')] ?? '').split(',').some((s) => OWNED_SHELF.test(s.trim())),
    }));
  }
  if (has('title') && has('read status')) {
    const owns = (row: string[]) => /^(yes|true|1)$/i.test(row[at('owned')]?.trim() ?? '');
    return shelved('storygraph', rows, columns, true, (row) => ({ shelf: row[at('read status')]?.trim() || 'read', owned: owns(row) }));
  }
  if (has('title') && has('author') && has('library status')) {
    // A backup guards cells that Excel would take for a formula.
    const plain = rows.slice(1).map((r) => r.map((c) => c.replace(/^'(?='*[=+\-@])/, '')));
    const { good, unreadable } = split(readRows(plain, columns, true));
    for (const r of good) Object.assign(r.book, readDetails(r.row[at('app details')]));
    const status = (r: { row: string[] }): Status => {
      const cell = r.row[at('library status')] ?? '';
      return /want/i.test(cell) ? 'wanted' : /read/i.test(cell) ? 'read' : 'owned';
    };
    const of = (s: Status) => good.filter((r) => status(r) === s).map((r) => r.book);
    return {
      source: 'library',
      unreadable,
      groups: nonEmpty([
        { name: 'Owned', status: 'owned', books: of('owned') },
        { name: 'Want to read', status: 'wanted', books: of('wanted') },
        { name: 'Read, not owned', status: 'read', books: of('read') },
      ]),
    };
  }

  const hasHeader = headerAt >= 0;
  const width = Math.max(...rows.map((r) => r.length), 1);
  const body = hasHeader ? rows.slice(1) : rows;
  const guess = guessColumns(body);
  if (hasHeader && !columns.title.length && !columns.isbn.length && filledCells(header) === 1) {
    throw new ImportError('This file lists authors but no titles. To add books by an author, use “Search for a book” and type the name.');
  }
  const titleColumn = choice?.titleColumn ?? columns.title[0] ?? (columns.author.length ? guess.others.find((c) => c !== columns.author[0]) : guess.title) ?? (columns.author[0] === 0 ? 1 : 0);
  // One column can hold both, as in "Title / Author", or "Dune by Frank Herbert" under "Book".
  const only = body.map((r) => bookFromLine(r[titleColumn] ?? '')).filter(Boolean);
  const combined =
    !choice &&
    (columns.title.length ? columns.author[0] === columns.title[0] || !columns.author.length : !columns.author.length && width === 1) &&
    (columns.author[0] === titleColumn || (only.length > 0 && only.filter((b) => b!.author).length >= only.length / 2));
  const authorColumn = combined
    ? -1
    : (choice?.authorColumn ?? columns.author[0] ?? findColumns(header, NAMES.lastName)[0] ?? (hasHeader ? undefined : guess.author) ?? -1);
  const used = { ...columns, title: [titleColumn], author: authorColumn >= 0 ? [authorColumn] : [] };
  const [seriesColumn] = findColumns(header, NAMES.series);
  const [volumeColumn] = findColumns(header, NAMES.volume);
  const readAll = (list: Table) => {
    const read = readRows(list, used);
    for (const r of read) {
      if (combined) Object.assign(r.book, bookFromLine(r.book.title, { commas: true }));
      if (r.book.isbn && (!r.book.title || toIsbn13(r.book.title) === r.book.isbn)) r.book.title = `ISBN ${r.book.isbn}`;
    }
    if (volumeColumn !== undefined) {
      const named = nameVolumes(read.map((r) => ({ title: r.book.title, series: r.row[seriesColumn ?? -1]?.trim() ?? '', volume: r.row[volumeColumn]?.trim() ?? '' })));
      read.forEach((r, i) => (r.book.title = named[i]!));
    }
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
  const isOwned = (r: ReadRow) => ownedColumn === undefined || saysYes(r.row[ownedColumn]);
  // So must one that says what became of a book.
  const [wantedColumn] = findColumns(header, NAMES.wanted);
  const [statusColumn] = findColumns(header, NAMES.status);
  const state = (r: ReadRow) => (statusColumn === undefined ? '' : (r.row[statusColumn] ?? ''));
  const isGone = (r: ReadRow) => /\b(sold|gave|given|donated|discarded|lost|returned|borrowed|verkauft|verschenkt)\b/i.test(state(r));
  const isWanted = (r: ReadRow) => !isGone(r) && (ownedColumn === undefined || !isOwned(r)) && ((wantedColumn !== undefined && (saysYes(r.row[wantedColumn]) || /^(wish|want|to.?(buy|get|read))/i.test(r.row[wantedColumn]!.trim()))) || /\b(wish\w*|want\w*|to.?(read|buy|get)|tbr|not owned|unowned|do not own|don'?t own|need|wunsch\w*|nicht vorhanden)\b/i.test(state(r)));
  const books = (list: ReadRow[]) => list.map((r) => r.book);
  // Having read a book does not mean owning it.
  const isRead = (r: ReadRow) => !isGone(r) && !isWanted(r) && (ownedColumn === undefined || !isOwned(r)) && /^\W*(read|finished|completed?|done|(currently )?reading|did not finish|dnf|abandoned|gelesen|lu|leído)\W*$/i.test(state(r));
  const read = books(good.filter(isRead));
  const kept = good.filter((r) => !isGone(r) && !isWanted(r) && !isRead(r));
  const others = books(kept.filter((r) => !isOwned(r)));
  const wanted = books(good.filter(isWanted));
  const gone = books(good.filter(isGone));
  return {
    source: 'table',
    unreadable,
    groups: nonEmpty([
      { name: others.length || wanted.length || gone.length || read.length ? 'Owned' : 'All books', status: 'owned', books: books(kept.filter(isOwned)) },
      { name: 'Not marked as owned', status: 'wanted', books: others },
      { name: 'Marked as wanted', status: 'wanted', books: wanted },
      { name: 'Marked as read', status: 'read', books: read },
      { name: 'Marked as sold or gone', status: 'skip', books: gone },
      // Left out unless the person says otherwise, but always shown.
      { name: 'Rows that may not be books', status: 'skip', books: books(notBooks) },
      { name: 'Rows hidden in the file', status: 'skip', books: books(hidden) },
    ]),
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

/** Finds the title and author columns by what is in them, for a table without column names. */
function guessColumns(rows: Table): { title: number | undefined; author: number | undefined; others: number[]; named: boolean } {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const columns = Array.from({ length: width }, (_, i) => {
    const cells = rows.map((r) => r[i]?.trim() ?? '').filter(Boolean);
    return {
      i,
      isText: cells.length >= rows.length / 2 && cells.filter((c) => /\p{L}/u.test(c)).length >= cells.length * 0.6,
      varied: new Set(cells).size >= cells.length / 2,
      people: cells.filter((c) => looksLikeName(tidyAuthor(c)) && !/\sby\s/.test(c)).length / (cells.length || 1),
    };
  }).filter((c) => c.isText);
  const people = columns.length > 1 ? [...columns].sort((a, b) => b.people - a.people)[0]! : undefined;
  const named = !!people && people.people >= 0.5;
  const others = columns.filter((c) => c.varied && !(named && c === people)).map((c) => c.i);
  const title = others[0];
  return { title, author: named ? people.i : columns.find((c) => c.i !== title)?.i, others, named };
}

/** Turns tables that sit side by side, or that have one column for each author, into a single table. */
function inOneTable(rows: Table): Table {
  const at = headerRow(rows);
  if (at >= 0) {
    const keys = rows[at]!.map(key);
    const start = Math.min(...[findColumns(rows[at]!, NAMES.title)[0], findColumns(rows[at]!, NAMES.author)[0]].map((c) => c ?? Infinity));
    const starts = keys.flatMap((k, i) => (k && k === keys[start] ? [i] : []));
    if (starts.length < 2) return rows;
    const parts = starts.map((from, i) => rows.slice(at).map((r) => r.slice(from, starts[i + 1])));
    if (!parts.every((p) => findColumns(p[0]!, NAMES.title).length)) return rows;
    return [parts[0]![0]!, ...parts.flatMap((p) => p.slice(1)).filter((r) => r.some((c) => c.trim()))];
  }
  const [top = [], ...rest] = rows;
  const cells = rest.flat().filter((c) => c.trim());
  const isAuthors = top.length >= 2 && rest.length > 0 && top.every(looksLikeName) && cells.filter(looksLikeName).length < cells.length * 0.4;
  return isAuthors ? [['Title', 'Author'], ...top.flatMap((author, i) => rest.flatMap((r) => (r[i]?.trim() ? [[r[i]!, author]] : [])))] : rows;
}

/** Adds the volume to titles that would otherwise look the same, such as every volume of "Saga". */
export function nameVolumes(list: { title: string; series: string; volume: string }[]): string[] {
  const count = new Map<string, Set<string>>();
  for (const { title, series, volume } of list) {
    const k = key(title || series);
    count.set(k, (count.get(k) ?? new Set()).add(volume));
  }
  return list.map(({ title, series, volume }) => {
    const name = title || series;
    const number = volume.match(/\d+(\.\d+)?/)?.[0];
    if (!name || !number || /#\s*\d/.test(name)) return title;
    const alike = count.get(key(name))!.size > 1 || !title || key(title) === key(series);
    return alike ? `${name} (${series || name}, #${Number(number)})` : title;
  });
}

const HEADING_WORDS = /\b(books|fiction|non.?fiction|shelf|shelves|bookcase|box|room|attic|bedroom|series|section|collection|authors?|novels|paperbacks?|hardbacks?|hardcovers?|e.?books?|audiobooks?|misc)\b/i;
const HEADING = /^(\p{L}|.*:|(my |the )?(adult |ya |young adult |children'?s |classic |modern |historical |contemporary )?(fiction|non.?fiction|novels?|poetry|poems|drama|plays|history|biograph(y|ies)|memoirs?|fantasy|sci.?fi|science( fiction)?|crime|mystery|mysteries|thrillers?|horror|romance|classics|comics|graphic novels|manga|cooking|cookbooks?|travel|art|philosophy|religion|psychology|self.?help|business|reference|children'?s books|kids|young adult|ya|humou?r|essays|short stories|other|misc(ellaneous)?|(living |bed)room|office|shelf \w+|box \w+)( books)?)$/iu;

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
    (/^(grand |sub ?)?totals?$/i.test(r.book.author) && !/\p{L}/u.test(r.book.title)) ||
    (    /^((grand |sub ?)?totals?|count|(number|count) of books)\b[^a-z]*(books?|titles?)?[^a-z]*$/i.test(r.book.title) && !/\p{L}/u.test(r.book.author));
  // A line such as "FICTION", "Poetry" or "BOOKS IN THE ATTIC" is a heading. Any other line, such as "MAUS", is a book without an author.
  const alone = good.filter((r) => !r.book.author && filledCells(r.row) === 1);
  const headings = new Set(authorColumn < 0 ? [] : alone.filter((r) => HEADING.test(r.book.title.trim()) || (r.book.title === r.book.title.toUpperCase() && HEADING_WORDS.test(r.book.title))));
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
      group = { name: shelfName(shelf), status: OWNED_SHELF.test(shelf) ? 'owned' : /^to-read$|\b(wish\w*|want|to-?buy|to-?get|tbr)\b/i.test(shelf) ? 'wanted' : /^(sold|(gave|given)-away|donated|borrowed|(from-)?(the-)?library(-books?|-loans?)?|unowned|not-owned)$/i.test(shelf) ? 'skip' : 'read', books: [] };
      shelves.set(shelf, group);
    }
    group.books.push(book);
  }
  return { source, unreadable, groups: nonEmpty([owned, ...shelves.values()]) };
}

const BULLET = /^\s*(?:[-*•·–]|\[[ x]?\]|\d{1,4}[.)])\s+/i;
/** "Stand by Me" and "Side by Side" name no author. */
const NOT_BY = /^(me|you|him|her|us|them|side|day|night|name|numbers?|design|heart|step|one|two)$/i;

/** Reads "Title by Author", "Title - Author", "Title (Author)", an ISBN or just a title. */
function bookFromLine(raw: string, how: { commas?: boolean; authorFirst?: boolean } = {}): ShelfGroup['books'][number] | undefined {
  const line = raw
    .replace(BULLET, '')
    .replace(/\s*\((1[4-9]|20)\d\d\)\s*$/, '')
    .trim();
  if (!line) return undefined;
  const isbn = /^[\d\sXx-]{10,17}$/.test(line) ? toIsbn13(line) : undefined;
  if (isbn) return { title: `ISBN ${isbn}`, author: '', isbn };
  const unquote = (s: string) => s.trim().replace(/^["“”'*_]+|["“”*_,]+$/g, '').trim();
  const make = (title: string, author: string) => ({ title: unquote(title), author: tidyAuthor(unquote(author)) });

  const tab = line.match(/^(.+?)\t+(.+)$/);
  if (tab) return make(tab[1]!, tab[2]!);
  if (/^(https?:\/\/|www\.)\S+$/i.test(line)) return undefined;
  const dash = line.match(/^(.+)\s+[-–—|/]\s+(.+)$/);
  const by = line.match(/^(.+)\s+by\s+(\p{Lu}.*)$/u);
  // "Tolkien, J.R.R. - The Silmarillion"
  if (dash && (how.authorFirst || /^\p{Lu}[\p{L}'’ -]+, (\p{Lu}\.\s?)+$/u.test(dash[1]!))) return make(dash[2]!, dash[1]!);
  // "Morrison, Toni - Sula"
  if (dash && /^\p{Lu}[\p{L}'’-]+( \p{Lu}[\p{L}'’-]+)?, \p{Lu}[\p{L}.]*( \p{Lu}\.?)*$/u.test(dash[1]!) && !looksLikeName(unquote(dash[2]!))) return make(dash[2]!, dash[1]!);
  if (dash && looksLikeName(unquote(dash[2]!))) return make(dash[1]!, dash[2]!);
  if (by && !NOT_BY.test(unquote(by[2]!)) && !/\s[-–—|/]\s/.test(by[2]!)) return make(by[1]!, by[2]!);
  if (dash) return make(dash[1]!, dash[2]!);
  const inBrackets = line.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (inBrackets && looksLikeName(inBrackets[2]!)) return make(inBrackets[1]!, inBrackets[2]!);
  const comma = how.commas ? line.match(/^(.+),\s+([^,]+)$/) : null;
  if (comma && looksLikeName(unquote(comma[2]!))) return make(comma[1]!, comma[2]!);
  const title = unquote(line);
  return title ? { title, author: '' } : undefined;
}

/** One book per line, possibly under headings. */
export function draftFromText(text: string): ImportDraft {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const share = (test: (l: string) => boolean) => lines.filter(test).length / lines.length;
  const how = {
    // Many titles have commas, so "Title, Author" is only believed when most lines look like it.
    commas: lines.length > 1 && share((l) => looksLikeName(l.split(/,\s+/).at(-1)!) && /,\s/.test(l)) >= 0.5,
    authorFirst: lines.length > 1 && share((l) => looksLikeName(l.replace(BULLET, '').split(/\s[-–—]\s/)[0]!) && !looksLikeName(l.split(/\s[-–—]\s/).at(-1)!) && /\s[-–—]\s/.test(l)) > 0.6,
  };
  const books: ShelfGroup['books'] = [];
  const headings: ShelfGroup['books'] = [];
  let author = '';
  lines.forEach((line, i) => {
    const isListed = (l: string | undefined) => !!l && (BULLET.test(l) || /^\s{2,}|^\t/.test(l));
    if (/:\s*$/.test(line) || (!isListed(line) && isListed(lines[i + 1]) && !/\sby\s|\s[-–—]\s/.test(line) && lines.filter(isListed).length >= lines.length / 2)) {
      const name = line.replace(/:\s*$/, '').trim();
      author = looksLikeName(name) ? name : '';
      if (!author) headings.push({ title: name, author: '' });
      return;
    }
    const book = bookFromLine(line, how);
    if (book) books.push(book.author || !author ? book : { ...book, author });
  });
  return {
    source: 'text',
    unreadable: 0,
    groups: nonEmpty([
      { name: 'All books', status: 'owned', books },
      { name: 'Lines that may be headings', status: 'skip', books: headings },
    ]),
  };
}

/** Excel on Windows still saves CSV files in older encodings, which would garble "é". */
export function decodeText(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes.slice(0, 2));
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Whole words of letters above 0xC0 are Cyrillic. In Western languages accents stand alone.
    const western = new TextDecoder('windows-1252').decode(bytes);
    return (western.match(/[À-ÿ]{4,}/g)?.length ?? 0) > 2 ? new TextDecoder('windows-1251').decode(bytes) : western;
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
  if (start === 'PK\x03\x04' && decodeText(bytes.slice(0, 120).buffer).includes('opendocument')) {
    throw new ImportError('This is an OpenDocument file. Save it as Excel (.xlsx) or CSV and import that.');
  }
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

/** What a backup keeps besides the usual columns, so that a restored library behaves like the old one. */
function readDetails(cell: string | undefined): Partial<NewBook> {
  try {
    const { calibre, coverId, statusChosen, authorChecked } = JSON.parse(cell || '{}') as Record<string, unknown>;
    const link = calibre as NewBook['calibre'];
    return {
      ...(typeof link?.id === 'string' && typeof link.seen?.title === 'string' && { calibre: link }),
      ...(typeof coverId === 'number' && { coverId }),
      ...(statusChosen === true && { statusChosen }),
      ...(authorChecked === true && { authorLookup: { state: 'checked', options: [] } }),
    };
  } catch {
    return {};
  }
}

function details(b: Partial<Book>): string {
  const kept = {
    ...(b.calibre && { calibre: b.calibre }),
    ...(b.coverId && { coverId: b.coverId }),
    ...(b.statusChosen && { statusChosen: true }),
    ...(!b.author && b.authorLookup?.state === 'checked' && { authorChecked: true }),
  };
  return Object.keys(kept).length ? JSON.stringify(kept) : '';
}

/** A copy of the library that this app, Excel and other book apps can read. */
export function toCsv(books: Partial<Book>[]): string {
  // An apostrophe in front stops Excel from running a cell as a formula. A title that already starts that way gets one more.
  const guard = (s: string) => (/^'*[=+\-@\t\r]/.test(s) ? `'${s}` : s);
  return Papa.unparse({
    fields: ['Title', 'Author', 'ISBN13', 'Year', 'Library Status', 'Date Added', 'Additional Authors', 'App Details'],
    data: books.map((b) => [guard(b.title ?? ''), guard(b.author ?? ''), b.isbn ?? '', b.year ?? '', b.status === 'owned' ? 'Owned' : b.status === 'read' ? 'Read, not owned' : 'Want to read', b.addedAt ?? '', guard(b.also ?? ''), details(b)]),
  });
}
