import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { booksFromCalibreDb } from '../src/lib/calibre';
import { decodeText, draftFromFile, draftFromPaste, draftFromSheets, draftFromTable, draftFromText, parseCsv, tidyAuthor, toCsv } from '../src/lib/importers';
import { bestPhotoMatches, explainsCover, photoScore, sameBook, SURE, withoutTaglines } from '../src/lib/match';
import { chooseAuthor, splitAtComma } from '../src/lib/authors';
import { authorKey, sortBooks } from '../src/lib/sort';
import { LibraryIndex } from '../src/lib/search';
import { LibraryStore, planAdd } from '../src/lib/store';
import { distance, toIsbn13, toTimestamp } from '../src/lib/text';
import type { Book } from '../src/lib/types';

const book = (title: string, author = '', extra: Partial<Book> = {}): Book => ({
  id: title + author, title, author, status: 'owned', addedAt: '2026-01-01', ...extra,
});

describe('ISBN', () => {
  it('reads the forms that exports use', () => {
    expect(toIsbn13('="0441013597"')).toBe('9780441013593');
    expect(toIsbn13('978-0-441-01359-3')).toBe('9780441013593');
    expect(toIsbn13(441013597)).toBe('9780441013593');
    expect(toIsbn13('080442957X')).toBe('9780804429573');
  });
  it('rejects wrong check digits and other text', () => {
    expect(toIsbn13('9780441013594')).toBeUndefined();
    expect(toIsbn13('=""')).toBeUndefined();
    expect(toIsbn13('B00B7NPRY8')).toBeUndefined();
  });
});

describe('sameBook', () => {
  const same = (a: [string, string], b: [string, string]) =>
    sameBook({ title: a[0], author: a[1] }, { title: b[0], author: b[1] });
  it('matches editions and spellings', () => {
    expect(same(['The Hobbit', 'J.R.R. Tolkien'], ['Hobbit', 'Tolkien, J. R. R.'])).toBe(true);
    expect(same(['Sapiens: A Brief History of Humankind', 'Yuval Noah Harari'], ['Sapiens', 'Yuval Noah Harari'])).toBe(true);
    expect(same(['Dune (Dune, #1)', 'Frank Herbert'], ['Dune', 'Frank Herbert'])).toBe(true);
    expect(same(['Les Misérables', 'Victor Hugo'], ['Les Miserables', 'Victor Hugo'])).toBe(true);
    expect(same(['Good Omens', 'Terry Pratchett, Neil Gaiman'], ['Good Omens', 'Neil Gaiman'])).toBe(true);
    expect(same(['Dune', ''], ['Dune', 'Frank Herbert'])).toBe(true);
  });
  it('keeps different books apart', () => {
    expect(same(['Dune', 'Frank Herbert'], ['Dune Messiah', 'Frank Herbert'])).toBe(false);
    expect(same(['Star Wars: Aftermath', 'Chuck Wendig'], ['Star Wars: Bloodline', 'Claudia Gray'])).toBe(false);
    expect(same(['Saga (Saga, #1)', 'Brian K. Vaughan'], ['Saga (Saga, #2)', 'Brian K. Vaughan'])).toBe(false);
    expect(same(['It', 'Stephen King'], ['It', 'Stephen Fry'])).toBe(false);
  });
});

describe('search', () => {
  const index = new LibraryIndex([
    book('The Hobbit', 'J.R.R. Tolkien'), book('Dune', 'Frank Herbert'), book('Dune Messiah', 'Frank Herbert'),
    book('Children of Dune', 'Frank Herbert'), book('Les Misérables', 'Victor Hugo'),
    book('Emma', 'Jane Austen', { isbn: '9780141439587' }),
  ]);
  const titles = (q: string) => index.search(q).map((b) => b.title);
  it('puts the exact title first', () => expect(titles('dune')).toEqual(['Dune', 'Dune Messiah', 'Children of Dune']));
  it('finds by author, part of a word, both together, and without accents', () => {
    expect(titles('tolk')).toEqual(['The Hobbit']);
    expect(titles('herbert mess')).toEqual(['Dune Messiah']);
    expect(titles('miserables')).toEqual(['Les Misérables']);
  });
  it('forgives typing mistakes', () => {
    expect(titles('hobbti')).toEqual(['The Hobbit']);
    expect(titles('tolkein')).toEqual(['The Hobbit']);
  });
  it('finds by ISBN and returns nothing for unknown books', () => {
    expect(titles('978-0-14-143958-7')).toEqual(['Emma']);
    expect(titles('neuromancer')).toEqual([]);
  });
  it('stays fast with 10,000 books', () => {
    const big = new LibraryIndex(Array.from({ length: 10_000 }, (_, i) => book(`Volume ${i} of the long story`, `Writer ${i % 700}`)));
    const start = performance.now();
    big.search('stroy 9999');
    expect(performance.now() - start).toBeLessThan(250);
  });
  it('counts swapped letters once', () => expect(distance('hobbti', 'hobbit')).toBe(1));
});

describe('photo matching', () => {
  const library = [
    book('The True Confessions of Charlotte Doyle', 'Avi'), book('Dune', 'Frank Herbert'), book('Dune Messiah', 'Frank Herbert'),
    book('Island of the Blue Dolphins', "Scott O'Dell"), book('It', 'Stephen King'), book('Bread and Roses, Too', 'Katherine Paterson'),
  ];
  const top = (text: string) => bestPhotoMatches(text, library)[0];
  // These strings are what the text reader returned for a real shelf photo.
  it('matches misread spines', () => {
    expect(top('AviThe True Confessions of Charlotfe Doyle')?.book.author).toBe('Avi');
    expect(top("O'Dell Island of the Blue Dolphins YEARLING")!.score).toBeGreaterThan(SURE);
    expect(top('PATERSON Bread and Roses, Too 7')!.score).toBeGreaterThan(SURE);
  });
  it('accepts names cut off at the edge of a spine', () => {
    expect(photoScore('BACIGAO DROWNED CITIES 811', book('The drowned cities', 'Paolo Bacigalupi'))).toBeGreaterThan(SURE);
    expect(photoScore('PRAU The PEOPLE of SPARKS 1.8', book('The People of Sparks', 'Jeanne DuPrau'))).toBeGreaterThan(SURE);
    expect(photoScore('LITTLE BROTHER CORY DOCTO', book('Little Women', 'Louisa May Alcott'))).toBeLessThan(SURE);
  });
  it('tells a sequel from the first book', () => {
    expect(top('FRANK HERBERT DUNE MESSIAH')?.book.title).toBe('Dune Messiah');
    expect(top('DUNE FRANK HERBERT')?.book.title).toBe('Dune');
  });
  it('is not sure about a different book by the same author, or a tiny title', () => {
    expect(photoScore('PATERSON JIP His Story', library[5]!)).toBeLessThan(SURE);
    expect(photoScore('IT WAS A DARK NIGHT', library[4]!)).toBeLessThan(SURE);
  });
});

describe('imports', () => {
  it('reads a Goodreads export and keeps unowned books apart', () => {
    const csv = `Book Id,Title,Author,Author l-f,Additional Authors,ISBN,ISBN13,My Rating,Publisher,Binding,Number of Pages,Year Published,Original Publication Year,Date Read,Date Added,Bookshelves,Bookshelves with positions,Exclusive Shelf,My Review,Spoiler,Private Notes,Read Count,Owned Copies
1,"Dune (Dune, #1)",Frank Herbert,"Herbert, Frank",,"=""0441013597""","=""9780441013593""",5,Ace,Paperback,604,2005,1965,,2020/01/01,,,read,,,,1,0
2,Emma,Jane Austen,"Austen, Jane",,"=""""","=""""",0,,,,2003,1815,,2020/01/01,to-read,to-read (#1),to-read,"A review,
on two lines",,,0,0
3,Beloved,Toni Morrison,"Morrison, Toni",,"=""""","=""""",0,,,,,1987,,2020/01/01,to-read,to-read (#2),to-read,,,,0,1`;
    const draft = draftFromTable(parseCsv(csv));
    expect(draft.source).toBe('goodreads');
    expect(draft.groups.map((g) => [g.name, g.status, g.books.map((b) => b.title)])).toEqual([
      ['Marked as owned', 'owned', ['Beloved']],
      ['Read', 'owned', ['Dune (Dune, #1)']],
      ['Want to read', 'wanted', ['Emma']],
    ]);
    expect(draft.groups[1]!.books[0]).toMatchObject({ isbn: '9780441013593', year: 1965 });
  });
  it('reads a StoryGraph export', () => {
    const csv = `Title,Authors,Contributors,ISBN/UID,Format,Read Status,Date Added,Last Date Read,Star Rating,Owned?
Good Omens,"Terry Pratchett, Neil Gaiman",,9780060853983,paperback,read,2024/01/01,,4.5,Yes
Piranesi,Susanna Clarke,,,digital,to-read,2024/01/01,,,No`;
    const draft = draftFromTable(parseCsv(csv));
    expect(draft.source).toBe('storygraph');
    expect(draft.groups.map((g) => [g.name, g.status])).toEqual([['Marked as owned', 'owned'], ['Want to read', 'wanted']]);
    expect(draft.groups[0]!.books[0]).toEqual({ title: 'Good Omens', addedAt: '2024-01-01T00:00:00.000Z', author: 'Terry Pratchett, Neil Gaiman', isbn: '9780060853983' });
  });
  it('reads spreadsheets with and without a heading row', () => {
    const named = draftFromTable([['Writer', 'Book Title'], ['Le Guin, Ursula K.', 'The Dispossessed'], ['x', '']]);
    expect(named.groups[0]!.books).toEqual([{ title: 'The Dispossessed', author: 'Ursula K. Le Guin' }]);
    expect(named.unreadable).toBe(1);
    const bare = draftFromTable([['Dune', 'Frank Herbert'], ['Emma', 'Jane Austen']]);
    expect(bare.groups[0]!.books).toHaveLength(2);
    const swapped = draftFromTable([['Frank Herbert', 'Dune']], { titleColumn: 1, authorColumn: 0 });
    expect(swapped.groups[0]!.books[0]).toEqual({ title: 'Dune', author: 'Frank Herbert' });
  });
  it('finds the column names below a heading', () => {
    const draft = draftFromTable([['My Books 2026'], ['Author', 'Book title', 'Notes'], ['Frank Herbert', 'Dune', 'x']]);
    expect(draft.groups[0]!.books).toEqual([{ title: 'Dune', author: 'Frank Herbert' }]);
  });
  it('does not count books marked as not owned', () => {
    const draft = draftFromTable([['Title', 'Author', 'Own?'], ['Dune', 'Frank Herbert', 'Yes'], ['Emma', 'Jane Austen', 'No'], ['Beloved', 'Toni Morrison', '']]);
    expect(draft.groups.map((g) => [g.status, g.books.length])).toEqual([['owned', 1], ['wanted', 2]]);
  });
  it('joins first and last names', () => {
    const draft = draftFromTable([['Title', 'Author First Name', 'Author Last Name'], ['Dune', 'Frank', 'Herbert']]);
    expect(draft.groups[0]!.books[0]!.author).toBe('Frank Herbert');
  });
  it('uses every sheet that lists books', () => {
    const draft = draftFromSheets([
      { name: 'Notes', rows: [['Read me']], hiddenRows: [], hidden: false },
      { name: 'Shelf', rows: [['Title', 'Author'], ['Dune', 'Frank Herbert']], hiddenRows: [], hidden: false },
      { name: 'Wishlist', rows: [['Title', 'Author'], ['Emma', 'Jane Austen']], hiddenRows: [], hidden: false },
    ]);
    expect(draft.groups.map((g) => [g.name, g.status, g.books[0]!.title])).toEqual([['Shelf', 'owned', 'Dune'], ['Wishlist', 'wanted', 'Emma'], ['Sheet that may not list books: Notes', 'skip', 'Read me']]);
  });
  it('keeps accents from older text files', () => {
    const bytes = Uint8Array.from([0x4d, 0x69, 0x73, 0xe9, 0x72, 0x61, 0x62, 0x6c, 0x65, 0x73]);
    expect(decodeText(bytes.buffer)).toBe('Misérables');
    expect(decodeText(new TextEncoder().encode('Misérables').slice().buffer)).toBe('Misérables');
  });
  it('reads text lists', () => {
    const draft = draftFromText('1. Dune by Frank Herbert\n- Emma - Jane Austen\n\n• "Beloved"\n1984 by George Orwell\nDeath by Black Hole\nCatch-22\n9780441013593');
    expect(draft.groups[0]!.books.map((b) => [b.title, b.author])).toEqual([
      ['Dune', 'Frank Herbert'], ['Emma', 'Jane Austen'], ['Beloved', ''], ['1984', 'George Orwell'],
      ['Death', 'Black Hole'], ['Catch-22', ''], ['ISBN 9780441013593', ''],
    ]);
  });
  it('tidies names', () => {
    expect(tidyAuthor('Tolkien, J.R.R.')).toBe('J.R.R. Tolkien');
    expect(tidyAuthor('Terry Pratchett, Neil Gaiman')).toBe('Terry Pratchett, Neil Gaiman');
    expect(tidyAuthor('Martin Luther King, Jr.')).toBe('Martin Luther King, Jr.');
  });
  it('restores its own backup', () => {
    const books = [book('Good Omens', 'Terry Pratchett, Neil Gaiman', { isbn: '9780060853983', year: 1990 }), book('Emma', 'Jane Austen', { status: 'wanted' })];
    const draft = draftFromTable(parseCsv(toCsv(books)));
    expect(draft.source).toBe('library');
    expect(draft.groups.map((g) => [g.status, g.books[0]!.title])).toEqual([['owned', 'Good Omens'], ['wanted', 'Emma']]);
    expect(draft.groups[0]!.books[0]).toEqual({ title: 'Good Omens', addedAt: '2026-01-01T00:00:00.000Z', author: 'Terry Pratchett, Neil Gaiman', isbn: '9780060853983', year: 1990 });
  });
});

describe('store', () => {
  it('skips duplicates and moves wanted books to owned', async () => {
    const store = await LibraryStore.open('test');
    await store.add([{ title: 'Emma', author: 'Jane Austen', status: 'wanted' }, { title: 'Dune', author: 'Frank Herbert', status: 'owned' }]);
    const again = await store.add([
      { title: 'Emma', author: 'Austen, Jane', status: 'owned' }, { title: 'Dune', author: 'Frank Herbert', status: 'wanted' },
      { title: 'Beloved', author: 'Toni Morrison', status: 'owned' }, { title: 'Beloved', author: 'Toni Morrison', status: 'owned' },
    ]);
    expect([again.added.length, again.promoted.length, again.skipped]).toEqual([1, 1, 2]);
    const all = await store.all();
    expect(all.map((b) => [b.title, b.status]).sort()).toEqual([['Beloved', 'owned'], ['Dune', 'owned'], ['Emma', 'owned']]);
    await store.remove([all[0]!.id]);
    expect(await store.all()).toHaveLength(2);
  });
  it('plans a 5,000 book import quickly', () => {
    const list = Array.from({ length: 5000 }, (_, i) => ({ title: `Book ${i}`, author: `Writer ${i}`, status: 'owned' as const }));
    const start = performance.now();
    expect(planAdd([], list).added).toHaveLength(5000);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('Calibre', () => {
  const CATALOG = `author_sort,authors,id,isbn,pubdate,title,uuid
"Herbert, Frank","Frank Herbert","1","9780441013593","1965-08-01T00:00:00+00:00","Dune","u1"
"Gaiman, Neil & Pratchett, Terry","Neil Gaiman & Terry Pratchett","2","","0101-01-01T00:00:00+00:00","Good Omens","u2"
"Unknown","Unknown","3","","0101-01-01T00:00:00+00:00","Beowulf","u3"`;
  const read = (csv: string) => draftFromTable(parseCsv(csv)).groups[0]!.books.map((b) => ({ ...b, status: 'owned' as const }));
  const apply = (library: Book[], plan: ReturnType<typeof planAdd>) => {
    const next = new Map(library.map((b) => [b.id, b]));
    for (const b of [...plan.added, ...plan.promoted, ...plan.updated, ...plan.linked]) next.set(b.id, b);
    return [...next.values()];
  };
  const counts = (p: ReturnType<typeof planAdd>) => [p.added.length, p.promoted.length, p.updated.length, p.linked.length];

  it('reads a CSV catalog', () => {
    expect(read(CATALOG).map(({ title, author, isbn, year }) => [title, author, isbn, year])).toEqual([
      ['Dune', 'Frank Herbert', '9780441013593', 1965],
      ['Good Omens', 'Neil Gaiman, Terry Pratchett', undefined, undefined],
      ['Beowulf', '', undefined, undefined],
    ]);
  });
  it('reads metadata.db', async () => {
    const db = new (await initSqlJs()).Database();
    db.run(`CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, pubdate TIMESTAMP, uuid TEXT, timestamp TIMESTAMP, series_index REAL DEFAULT 1);
      CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
      CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
      CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER, type TEXT, val TEXT);
      INSERT INTO books (id, title, pubdate, uuid, timestamp) VALUES (1, 'Good Omens', '1990-05-01 00:00:00+00:00', 'u2', '2020-01-02 10:11:12.123456+00:00'), (2, 'Loose', '0101-01-01 00:00:00+00:00', 'u9', NULL);
      INSERT INTO authors VALUES (1, 'Terry Pratchett'), (2, 'Gaiman| Neil');
      INSERT INTO books_authors_link VALUES (1, 1, 2), (2, 1, 1);
      INSERT INTO identifiers VALUES (1, 1, 'goodreads', '12067'), (2, 1, 'isbn', '9780060853983');`);
    const books = booksFromCalibreDb(db);
    expect(books[0]).toMatchObject({ title: 'Good Omens', author: 'Neil Gaiman, Terry Pratchett', isbn: '9780060853983', year: 1990, addedAt: '2020-01-02T10:11:12.123Z', calibre: { id: 'u2' } });
    expect(books[1]).toMatchObject({ title: 'Loose', author: '' });
  });
  it('changes nothing when the same library is imported again', () => {
    const library = apply([], planAdd([], read(CATALOG)));
    expect(counts(planAdd(library, read(CATALOG)))).toEqual([0, 0, 0, 0]);
  });
  it('takes over changes and new books, even after a rename', () => {
    const library = apply([], planAdd([], read(CATALOG)));
    const later = `${CATALOG.replace('"Beowulf"', '"The Tale of Grendel"')}\n"x","Jane Austen","4","","","Emma","u4"`;
    const plan = planAdd(library, read(later));
    expect(counts(plan)).toEqual([1, 0, 1, 0]);
    expect(plan.updated[0]!.title).toBe('The Tale of Grendel');
    expect(counts(planAdd(apply(library, plan), read(later)))).toEqual([0, 0, 0, 0]);
  });
  it('keeps details edited in the app', () => {
    const library = apply([], planAdd([], read(CATALOG))).map((b) => (b.title === 'Beowulf' ? { ...b, title: 'My Beowulf' } : b));
    const later = CATALOG.replace('"Beowulf"', '"Beowulf (new)"').replace('"Unknown","Unknown"', '"x","Seamus Heaney"');
    const plan = planAdd(library, read(later));
    expect(plan.updated.map((b) => [b.title, b.author])).toEqual([['My Beowulf', 'Seamus Heaney']]);
  });
  it('joins books that came from elsewhere, without duplicating them', () => {
    const library = planAdd([], [
      { title: 'Dune (Dune, #1)', author: 'Frank Herbert', status: 'owned' },
      { title: 'Good Omens', author: 'Terry Pratchett', status: 'wanted' },
    ]).added;
    const plan = planAdd(library, read(CATALOG));
    expect(counts(plan)).toEqual([1, 1, 0, 1]);
    expect(plan.linked[0]!.title).toBe('Dune (Dune, #1)');
    expect(counts(planAdd(apply(library, plan), read(CATALOG)))).toEqual([0, 0, 0, 0]);
  });
});

describe('sorting', () => {
  it('files authors by last name', () => {
    expect(['Ursula K. Le Guin', 'Simone de Beauvoir', 'Kurt Vonnegut Jr.', 'Neil Gaiman, Terry Pratchett', 'John le Carré', 'Homer', ''].map(authorKey)).toEqual([
      'le guin ursula k', 'beauvoir simone de', 'vonnegut kurt', 'gaiman neil', 'le carre john', 'homer', '',
    ]);
  });
  const list = [
    book('The Zoo', 'Amy Adams', { addedAt: '2026-01-03T00:00:00.000Z' }),
    book('Beowulf', '', { addedAt: '2026-01-02T00:00:00.000Z' }),
    book('Apple', 'Bob Young', { addedAt: '2026-01-01T00:00:00.000Z' }),
    book('Aardvark', 'Bob Young', { addedAt: '2026-01-01T00:00:00.000Z' }),
  ];
  const titles = (by: 'title' | 'author' | 'added') => sortBooks(list, by).map((b) => b.title);
  it('sorts by title, author and newest', () => {
    expect(titles('title')).toEqual(['Aardvark', 'Apple', 'Beowulf', 'The Zoo']);
    expect(titles('author')).toEqual(['The Zoo', 'Aardvark', 'Apple', 'Beowulf']);
    expect(titles('added')).toEqual(['The Zoo', 'Beowulf', 'Aardvark', 'Apple']);
  });
  it('reads only dates it can be sure of', () => {
    expect(toTimestamp('2023/5/14')).toBe('2023-05-14T00:00:00.000Z');
    expect(toTimestamp('05/06/2023')).toBeUndefined();
    expect(toTimestamp('0101-01-01')).toBeUndefined();
    expect(toTimestamp('2023/13/45')).toBeUndefined();
  });
  it('keeps the dates of an import and of a backup, and fills them in later', () => {
    const rows = [['Title', 'Author', 'Exclusive Shelf', 'Date Added'], ['Dune', 'Frank Herbert', 'read', '2019/03/04']];
    const incoming = draftFromTable(rows).groups[0]!.books.map((b) => ({ ...b, status: 'owned' as const }));
    const [dune] = planAdd([], incoming).added;
    expect(dune!.addedAt).toBe('2019-03-04T00:00:00.000Z');
    expect(draftFromTable(parseCsv(toCsv([dune!]))).groups[0]!.books[0]!.addedAt).toBe(dune!.addedAt);
    const later = planAdd([book('Dune', 'Frank Herbert', { addedAt: '2026-12-22T00:00:00.000Z' })], incoming);
    expect([later.added.length, later.linked[0]!.addedAt]).toEqual([0, dune!.addedAt]);
  });
});

describe('messy lists', () => {
  const H = ['Title', 'Author'];
  const rows = [['Dune', 'Frank Herbert'], ['Emma', 'Jane Austen'], ['Beloved', 'Toni Morrison'], ['Kindred', 'Octavia E. Butler']];
  const owned = (d: ReturnType<typeof draftFromTable>) => d.groups.filter((g) => g.status === 'owned').flatMap((g) => g.books.map((b) => [b.title, b.author]));
  const sheet = (name: string, list: string[][], hidden = false, hiddenRows: string[][] = []) => ({ name, rows: list, hidden, hiddenRows });

  it.each([
    ['totals', [H, ...rows, ['Total', '4'], ['Total books: 4', '']]],
    ['headings', [H, ['FICTION', ''], ...rows]],
    ['repeated column names', [H, ...rows.slice(0, 2), H, ...rows.slice(2)]],
    ['formula results', [H, ...rows, ['0', '0'], ['0', '0']]],
    ['other column names', [['Title of Book', 'Author Name(s)'], ...rows]],
    ['a number column', [['No.', 'Title of Book', 'Author Name(s)'], ...rows.map((r, i) => [String(i + 1), ...r])]],
    ['both in one column', [['Title / Author'], ...rows.map((r) => [r.join(' by ')])]],
    ['both in one column with a comma', [['Title, Author'], ...rows.map((r) => [r.join(', ')])]],
    ['authors as headings', [['Author', 'Title'], ...rows.flatMap(([t, a]) => [[a!, ''], ['', t!]])]],
  ])('does not take %s for books', (_, table) => {
    expect(owned(draftFromTable(table))).toEqual(rows);
  });
  it('uses each book once across sheets, and leaves out what is hidden', () => {
    const draft = draftFromSheets([
      sheet('All', [H, ...rows], false, [['Walden', 'Henry David Thoreau']]),
      sheet('By author', [H, ...rows]),
      sheet('Old', [H, ['Ulysses', 'James Joyce']], true),
      sheet('Kinds', [['Name', 'Value'], ['Paperback', '1']]),
    ]);
    expect(owned(draft)).toEqual(rows);
    expect(draft.groups.filter((g) => g.status === 'skip').map((g) => g.name)).toEqual(['All: Rows hidden in the file', 'Hidden sheet: Old', 'Sheet that may not list books: Kinds']);
  });
  it.each([
    ['one column', 'Title\nEat, Pray, Love\nDune\nThe Lion, the Witch and the Wardrobe', [['Eat, Pray, Love', ''], ['Dune', ''], ['The Lion, the Witch and the Wardrobe', '']]],
    ['no column names', 'Eat, Pray, Love\nDune\nMe, Myself', [['Eat, Pray, Love', ''], ['Dune', ''], ['Me, Myself', '']]],
    ['title and author', 'Title,Author\nEat, Pray, Love,Elizabeth Gilbert\nDune,Frank Herbert', [['Eat, Pray, Love', 'Elizabeth Gilbert'], ['Dune', 'Frank Herbert']]],
    ['author last name first', 'Title,Author\nDune,Herbert, Frank\nEmma,Jane Austen', [['Dune', 'Frank Herbert'], ['Emma', 'Jane Austen']]],
    ['author column first', 'Author,Title\nElizabeth Gilbert,Eat, Pray, Love', [['Eat, Pray, Love', 'Elizabeth Gilbert']]],
    ['spaces between columns', 'Title, Author\nEat, Pray, Love, Elizabeth Gilbert\nDune, Frank Herbert', [['Eat, Pray, Love', 'Elizabeth Gilbert'], ['Dune', 'Frank Herbert']]],
    ['quotes', 'Title,Author\n"Eat, Pray, Love",Elizabeth Gilbert', [['Eat, Pray, Love', 'Elizabeth Gilbert']]],
    ['semicolons', 'Title;Author\nEat, Pray, Love;Elizabeth Gilbert', [['Eat, Pray, Love', 'Elizabeth Gilbert']]],
  ])('keeps commas in titles: %s', async (_, text, expected) => {
    expect(owned(await draftFromFile(new File([text], 'books.csv')))).toEqual(expected);
    expect(owned(await draftFromFile(new File([text], 'books.txt')))).toEqual(expected);
    expect(owned(draftFromPaste(text))).toEqual(expected);
  });
});

describe('found by the audit', () => {
  const owned = (d: ReturnType<typeof draftFromTable>) => d.groups.filter((g) => g.status === 'owned').flatMap((g) => g.books.map((b) => [b.title, b.author]));
  const mine = [
    book('Dune', 'Frank Herbert'), book('Nineteen Eighty-Four', 'George Orwell'), book('Slaughterhouse-Five', 'Kurt Vonnegut'), book('Catch-22', 'Joseph Heller'),
    book('Twelve Angry Men', 'Reginald Rose'), book('It', 'Stephen King'), book('Harry Potter and the Goblet of Fire', 'J.K. Rowling'), book('Good Omens', 'Terry Pratchett', { also: 'Neil Gaiman' }),
  ];
  const index = new LibraryIndex(mine);
  it.each([
    ['jk rowling', 'Harry Potter and the Goblet of Fire'], ['Dune by Frank Herbert', 'Dune'], ['the dune', 'Dune'], ['1984', 'Nineteen Eighty-Four'],
    ['slaughterhouse 5', 'Slaughterhouse-Five'], ['slaughter house five', 'Slaughterhouse-Five'], ['catch22', 'Catch-22'], ['12 angry men', 'Twelve Angry Men'], ['good omens gaiman', 'Good Omens'],
  ])('finds "%s"', (query, title) => expect(index.search(query)[0]?.title).toBe(title));
  it('shows close books without claiming a match', () => {
    expect(index.search('steven king')).toEqual([]);
    expect(index.near('steven king').map((b) => b.title)).toEqual(['It']);
    expect(index.search('children of dune')).toEqual([]);
  });

  const cover = (...lines: [string, number][]) => lines.map(([text, size]) => ({ text, size }));
  it('does not take the author\'s other books on a cover for the title', () => {
    const lines = withoutTaglines(cover(['CARRIE', 90], ['STEPHEN KING', 50], ['AUTHOR OF THE STAND', 20]));
    expect(lines.map((l) => l.text)).toEqual(['CARRIE', 'STEPHEN KING']);
    expect(explainsCover(cover(['FOUNDATION', 90], ['AND EMPIRE', 90], ['ISAAC ASIMOV', 50]), book('Foundation', 'Isaac Asimov'))).toBe(false);
    expect(explainsCover(cover(['FOUNDATION', 90], ['ISAAC ASIMOV', 50]), book('Foundation', 'Isaac Asimov'))).toBe(true);
    expect(explainsCover(cover(['1984', 90], ['GEORGE ORWELL', 80]), mine[1]!)).toBe(true);
  });
  it.each([
    ['Lion, the Witch and the Wardrobe, The', 'The Lion, the Witch and the Wardrobe', true], ['Frankenstein', 'Frankenstein; or, The Modern Prometheus', true],
    ['Saga, Volume 1', 'Saga, Vol. 1', true], ['Saga, Vol. 1', 'Saga, Vol. 2', false], ['Dune (40th Anniversary Edition)', 'Dune', true],
  ])('compares %s and %s', (a, b, same) => expect(sameBook({ title: a, author: 'A Writer' }, { title: b, author: 'A Writer' })).toBe(same));

  it('keeps wanted and sold books out of the owned ones', () => {
    const draft = draftFromTable([['Title', 'Author', 'Status'], ['Dune', 'F H', 'Owned'], ['Babel', 'R K', 'Wishlist'], ['Emma', 'J A', 'Lent to Sam'], ['It', 'S K', 'Sold']]);
    expect(draft.groups.map((g) => [g.status, g.books.map((b) => b.title)])).toEqual([['owned', ['Dune', 'Emma']], ['wanted', ['Babel']], ['skip', ['It']]]);
  });
  it('believes "No" in StoryGraph once some books say "Yes"', () => {
    const csv = (a: string) => `Title,Authors,Read Status,Owned?\nEmma,Jane Austen,read,${a}\nPiranesi,Susanna Clarke,read,No`;
    expect(owned(draftFromTable(parseCsv(csv('Yes'))))).toHaveLength(1);
    expect(owned(draftFromTable(parseCsv(csv('No'))))).toHaveLength(2);
  });
  it.each([
    ['tables side by side', [['Fiction', '', 'Facts', ''], ['Title', 'Author', 'Title', 'Author'], ['Dune', 'Frank Herbert', 'Cosmos', 'Carl Sagan']], [['Dune', 'Frank Herbert'], ['Cosmos', 'Carl Sagan']]],
    ['a column for each author', [['Stephen King', 'Jane Austen'], ['It', 'Emma'], ['Carrie', 'Persuasion']], [['It', 'Stephen King'], ['Carrie', 'Stephen King'], ['Emma', 'Jane Austen'], ['Persuasion', 'Jane Austen']]],
    ['volumes', [['Series', 'Vol', 'Title', 'Author'], ['Saga', '1', 'Saga', 'Brian K. Vaughan'], ['Saga', '2', '', 'Brian K. Vaughan']], [['Saga (Saga, #1)', 'Brian K. Vaughan'], ['Saga (Saga, #2)', 'Brian K. Vaughan']]],
    ['the author first', [['Frank Herbert', 'Dune'], ['Lynne Truss', 'Eats, Shoots & Leaves'], ['Stephen King', 'It']], [['Dune', 'Frank Herbert'], ['Eats, Shoots & Leaves', 'Lynne Truss'], ['It', 'Stephen King']]],
    ['title and author under "Book"', [['Book'], ['Dune by Frank Herbert'], ['It by Stephen King']], [['Dune', 'Frank Herbert'], ['It', 'Stephen King']]],
    ['only ISBNs', [['ISBN'], ['9780441013593']], [['ISBN 9780441013593', '']]],
  ])('reads a table with %s', (_, table, expected) => expect(owned(draftFromTable(table))).toEqual(expected));
  it('reads the ways people write lists', () => {
    const text = 'My books:\n1. Dune - Frank Herbert\n• Pride and Prejudice (Jane Austen)\nStand by Me\nSide by Side - John Smith\nTolkien, J.R.R. - The Silmarillion\n"The Road" by Cormac McCarthy (2006)';
    expect(owned(draftFromText(text))).toEqual([['Dune', 'Frank Herbert'], ['Pride and Prejudice', 'Jane Austen'], ['Stand by Me', ''], ['Side by Side', 'John Smith'], ['The Silmarillion', 'J.R.R. Tolkien'], ['The Road', 'Cormac McCarthy']]);
    expect(owned(draftFromText('Agatha Christie\n- Curtain\n- Nemesis\n\nJane Austen\n- Emma'))).toEqual([['Curtain', 'Agatha Christie'], ['Nemesis', 'Agatha Christie'], ['Emma', 'Jane Austen']]);
    expect(splitAtComma('Beloved, Toni Morrison')).toEqual({ title: 'Beloved', author: 'Toni Morrison' });
    expect(splitAtComma('Eat, Pray, Love')).toBeUndefined();
  });
  it('reads Russian Windows files', () => {
    const bytes = Uint8Array.from([0xc2, 0xee, 0xe9, 0xed, 0xe0, 0x20, 0xec, 0xe8, 0xf0, 0xee, 0xe2, 0x20, 0xe4, 0xee, 0xec, 0xe0]);
    expect(decodeText(bytes.buffer)).toBe('Война миров дома');
  });
  it('restores titles that look like formulas', () => {
    const b = book('-Minus', '@evil');
    expect(draftFromTable(parseCsv(toCsv([b]))).groups[0]!.books[0]).toMatchObject({ title: '-Minus', author: '@evil' });
  });
});

describe('finding authors', () => {
  const found = (title: string, author: string, editions: number) => ({ title, author, editions });
  it('fills in a well-known book', () => {
    const r = chooseAuthor('Dune', [found('Dune', 'Frank Herbert', 120), found('Dune', 'Someone Else', 2), found('Dune Messiah', 'Frank Herbert', 90)]);
    expect([r.state, r.options[0]!.author]).toEqual(['found', 'Frank Herbert']);
  });
  it('asks when several books share the title', () => {
    const r = chooseAuthor('The Gift', [found('The Gift', 'Vladimir Nabokov', 30), found('The Gift', 'Lewis Hyde', 20)]);
    expect([r.state, r.options.length]).toEqual(['unsure', 2]);
  });
  it('does not guess from other titles', () => {
    expect(chooseAuthor('Zorblax', [found('Zorblax Returns', 'A. Nobody', 9)]).state).toBe('unknown');
  });
});
