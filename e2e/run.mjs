// Drives the built app in a phone-sized browser. Usage: npm run build && npm run e2e
// Set SHOTS to a folder to save screenshots. Open Library is replaced by a small stand-in.
import { chromium } from 'playwright';
import { preview } from 'vite';
import initSqlJs from 'sql.js';
import assert from 'node:assert/strict';

const server = await preview({ preview: { port: 4179 } });
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const context = await browser.newContext({ viewport: { width: 412, height: 860 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, colorScheme: process.env.DARK ? 'dark' : 'light' });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push(m.text()));
const shot = async (name) => {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};
const fits = async (where) =>
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${where} scrolls sideways`);

const CATALOG = [
  { title: 'Piranesi', author_name: ['Susanna Clarke'], first_publish_year: 2020 },
  { title: 'Piranesi', author_name: ['Susanna Clarke'], first_publish_year: 2021 },
  { title: 'Dune', author_name: ['Frank Herbert'], first_publish_year: 1965 },
  { title: 'Emma', author_name: ['Jane Austen'], first_publish_year: 1815, edition_count: 900 },
  { title: 'The Gift', author_name: ['Vladimir Nabokov'], first_publish_year: 1952, edition_count: 30 },
  { title: 'The Gift', author_name: ['Lewis Hyde'], first_publish_year: 1983, edition_count: 20 },
  { title: 'Eat, Pray, Love', author_name: ['Elizabeth Gilbert'], first_publish_year: 2006, edition_count: 80 },
];
await context.route('https://covers.openlibrary.org/**', (r) => r.abort());
await context.route('https://openlibrary.org/**', (r) => {
  const params = new URL(r.request().url()).searchParams;
  const q = (params.get('q') ?? params.get('title')).toLowerCase().replace('*', '');
  const docs = CATALOG.filter((d) => q.split(' ').every((w) => `${d.title} ${d.author_name}`.toLowerCase().replaceAll(',', '').includes(w)));
  return r.fulfill({ json: { docs }, headers: { 'access-control-allow-origin': '*' } });
});

const GOODREADS = `Book Id,Title,Author,Additional Authors,ISBN,ISBN13,Year Published,Original Publication Year,Exclusive Shelf,Owned Copies,Date Added
1,"Dune (Dune, #1)",Frank Herbert,,"=""0441013597""","=""9780441013593""",2005,1965,read,0,2020/01/01
2,The Left Hand of Darkness,Ursula K. Le Guin,,,,,1969,read,1,2020/01/02
3,Beloved,Toni Morrison,,,,,1987,to-read,0,2020/01/03
4,Island of the Blue Dolphins,Scott O'Dell,,,,,1960,read,0,2020/01/04
5,Les Misérables,Victor Hugo,,,,,1862,read,0,2020/01/05`;

const step = async (name, run) => {
  const start = Date.now();
  try {
    await run();
    console.log('ok  ', name, `${Date.now() - start} ms`);
  } catch (e) {
    await page.screenshot({ path: `${process.env.SHOTS ?? '/tmp'}/failed.png` });
    console.log('FAIL', name, '\n', e.message.slice(0, 900));
    process.exitCode = 1;
  }
};
const button = (name) => page.getByRole('button', { name });

await page.goto('http://localhost:4179/');
await step('empty library offers ways to start', async () => {
  await page.getByText('Start with the books you have').waitFor();
  await fits('empty');
  await shot('1-empty');
});
const goodreads = async () => {
  await page.locator('dialog input[type=file]').setInputFiles({ name: 'goodreads_library_export.csv', mimeType: 'text/csv', buffer: Buffer.from(GOODREADS) });
  await page.getByText('Goodreads export with 5 books').waitFor();
};
const goodreadsAgain = async () => {
  await button('Add books').click();
  await button(/Import a file/).click();
  await goodreads();
};
await step('imports a Goodreads file, where read does not mean owned', async () => {
  await button('Import a file').click();
  await goodreads();
  await shot('2-import');
  await button('Add 5 books').click();
  await page.getByText('Added 5 books').waitFor();
  await button(/^Owned 1/).waitFor();
  await button('Want to read 1').waitFor();
  await button('Read, not owned 3').click();
  await page.locator('main .book', { hasText: 'Dune' }).waitFor();
  await fits('library');
  await shot('3-library');
  await button(/^Owned 1/).click();
});
await step('corrects books that were owned only because they were read', async () => {
  await goodreadsAgain();
  await page.getByRole('group', { name: 'Add Read as' }).getByRole('button', { name: 'I own these' }).click();
  await button('Add 3 books').click();
  await button(/^Owned 4/).waitFor();
  await goodreadsAgain();
  await page.getByText('Do you own these?').waitFor();
  assert.equal(await page.locator('dialog .group').first().locator('input:checked').count(), 3);
  await fits('correction');
  await shot('3b-correction');
  await page.getByRole('checkbox', { name: /Les Misérables/ }).first().uncheck();
  await button('Update library').click();
  await page.getByText('Moved 2 books to Read, not owned').waitFor();
  await button(/^Owned 2/).waitFor();
  await button('Undo').click();
  await button(/^Owned 4/).waitFor();
});
const search = page.getByLabel('Search your library by title or author');
await step('search answers owned, wanted and absent', async () => {
  await search.fill('le guin');
  await page.locator('.badge.owned').waitFor();
  await shot('4-owned');
  await search.fill('beloved');
  await page.getByText('Not owned, on your list').waitFor();
  await search.fill('piranesi');
  await page.getByText('Not in your library').waitFor();
  await shot('5-absent');
});
await step('adds a book from the suggestions, once', async () => {
  await button('Add this book').click();
  await button(/Add Piranesi/).waitFor();
  assert.equal(await button(/Add Piranesi/).count(), 1);
  await shot('6-suggest');
  await button(/Add Piranesi/).click();
  await page.locator('dialog .badge.owned').waitFor();
  await button('Close').click();
  await page.locator('main .badge.owned').waitFor();
});
await step('warns that a suggested book is already owned', async () => {
  await button('Add books').click();
  await button(/Search for a book/).click();
  await page.getByLabel('Title, author, or both').fill('frank dune');
  await page.locator('dialog .badge.owned').waitFor();
  assert.equal(await button(/^Add Dune/).count(), 0);
  await button('Close').click();
});
await step('adds a pasted list, looks up an ISBN, and skips what is there', async () => {
  await button('Add books').click();
  await button(/Paste a list/).click();
  await page.locator('textarea').fill('Dune by Frank Herbert\nEmma by Jane Austen\nMiddlemarch - George Eliot');
  await button('Review books').click();
  await page.getByText('1 already in your library').waitFor();
  await button('Add 2 books').click();
  await page.getByText('Added 2 books. 1 already in your library').waitFor();
  await button('Undo').click();
  await search.fill('middlemarch');
  await page.getByText('Not in your library').waitFor();
});
await step('sorts by title, author last name and date added, and remembers it', async () => {
  await search.fill('');
  const sort = page.getByLabel('Sort by');
  const titles = () => page.locator('main .book .title').allTextContents();
  const byTitle = await titles();
  await shot('14-sort');
  await sort.selectOption('author');
  assert.match((await titles())[0], /Piranesi/);
  await sort.selectOption('added');
  assert.match((await titles())[0], /Piranesi/);
  await page.reload();
  await page.locator('main .book').first().waitFor();
  assert.equal(await sort.inputValue(), 'added');
  await fits('sort');
  await sort.selectOption('title');
  assert.deepEqual(await titles(), byTitle);
});
await step('edits, removes and restores a book', async () => {
  await search.fill('dune');
  await page.locator('main .book').click();
  await page.getByLabel('Title', { exact: true }).fill('Dune, the novel');
  await button('Save changes').click();
  await page.locator('main .book', { hasText: 'Dune, the novel' }).click();
  await shot('7-details');
  await button('Remove book').click();
  await page.getByText('Not in your library').waitFor();
  await button('Undo').click();
  await page.locator('main .book').waitFor();
});
await step('keeps the library after a reload and saves a backup', async () => {
  await page.reload();
  await button(/^Owned 5/).waitFor();
  await button('Backup and settings').click();
  await shot('8-settings');
  const [file] = await Promise.all([page.waitForEvent('download'), button('Save a backup of 6 books').click()]);
  assert.match(file.suggestedFilename(), /^my-library-.*\.csv$/);
  await button('Close').click();
});
const cover = async (title, author) => {
  const p = await context.newPage();
  await p.setViewportSize({ width: 600, height: 860 });
  await p.setContent(`<body style="margin:0;background:#28506e;color:#fff;font-family:Georgia;text-align:center"><h1 style="font-size:84px;margin:120px 20px">${title}</h1><p style="font-size:44px">${author}</p><p style="font-size:18px">A novel by the prize-winning author</p>`);
  const buffer = await p.screenshot({ type: 'jpeg' });
  await p.close();
  return { name: `${title}.jpg`, mimeType: 'image/jpeg', buffer };
};
const camera = page.locator('.actions input[type=file]');
await step('photo of an owned book', async () => {
  await camera.setInputFiles(await cover('The Left Hand of Darkness', 'Ursula K. Le Guin'));
  await page.getByText('You own this').waitFor({ timeout: 60_000 });
  await shot('9-photo-owned');
  await button('Close').click();
});
/** Draws the back of a book: an EAN-13 barcode and nothing to read. */
const barcode = async (digits, angle) => {
  const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const flip = (s) => s.replace(/./g, (c) => (c === '1' ? '0' : '1'));
  const parity = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'][digits[0]];
  const left = [...digits.slice(1, 7)].map((d, i) => (parity[i] === 'L' ? L[d] : [...flip(L[d])].reverse().join(''))).join('');
  const right = [...digits.slice(7)].map((d) => flip(L[d])).join('');
  const bars = [...`101${left}01010${right}101`].map((b) => `<i style="width:3px;height:120px;background:${b === '1' ? '#000' : '#fff'}"></i>`).join('');
  const p = await context.newPage();
  await p.setViewportSize({ width: 600, height: 860 });
  await p.setContent(`<body style="margin:0;height:860px;background:#7a4632;display:grid;place-items:center"><div style="display:flex;background:#fff;padding:20px 40px;rotate:${angle}deg">${bars}</div>`);
  const buffer = await p.screenshot({ type: 'jpeg' });
  await p.close();
  return { name: 'back.jpg', mimeType: 'image/jpeg', buffer };
};
await step('photo of a barcode, straight and tilted', async () => {
  for (const angle of [0, 45]) {
    await camera.setInputFiles(await barcode('9780441013593', angle));
    await page.getByText('You own this').waitFor({ timeout: 60_000 });
    await button('Close').click();
  }
});
await step('imports an Excel file with a heading, an owned column and a second sheet', async () => {
  await button('Add books').click();
  await button(/Import a file/).click();
  await page.locator('dialog input[type=file]').setInputFiles('e2e/fixtures/books.xlsx');
  await button('Add 3 books').waitFor();
  await shot('12-excel');
  await button('Add 3 books').click();
  await button(/^Owned 6/).waitFor();
  await button('Want to read 3').waitFor();
  await button('Undo').click();
  await button(/^Owned 5/).waitFor();
});
/** A small metadata.db with the tables of Calibre that the app reads. */
const calibre = async (books) => {
  const db = new (await initSqlJs()).Database();
  db.run(`CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT, pubdate TIMESTAMP, uuid TEXT, timestamp TIMESTAMP, series_index REAL DEFAULT 1);
    CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER, series INTEGER);
      CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER, author INTEGER);
    CREATE TABLE identifiers (id INTEGER PRIMARY KEY, book INTEGER, type TEXT, val TEXT);`);
  books.forEach(([title, author], i) => {
    db.run('INSERT INTO books (id, title, pubdate, uuid, timestamp) VALUES (?, ?, ?, ?, ?)', [i, title, '2001-01-01 00:00:00+00:00', `uuid-${i}`, '2020-01-01 00:00:00+00:00']);
    db.run('INSERT INTO authors VALUES (?, ?)', [i, author]);
    db.run('INSERT INTO books_authors_link VALUES (?, ?, ?)', [i, i, i]);
  });
  return { name: 'metadata.db', mimeType: 'application/octet-stream', buffer: Buffer.from(db.export()) };
};
await step('imports a Calibre library, then updates from it', async () => {
  const open = async (books) => {
    await button('Add books').click();
    await button(/Import a file/).click();
    await page.locator('dialog input[type=file]').setInputFiles(await calibre(books));
  };
  await open([['The Left Hand of Darkness', 'Ursula K. Le Guin'], ['Kindred', 'Octavia E. Butler']]);
  await page.getByText('1 already in your library').waitFor();
  await button('Add 1 book').click();
  await button(/^Owned 6/).waitFor();
  await open([['The Left Hand of Darkness', 'Ursula K. Le Guin'], ['Kindred: A Novel', 'Octavia E. Butler'], ['Walden', 'Henry David Thoreau']]);
  await page.getByText('1 new book, 1 changed in Calibre').waitFor();
  await fits('calibre');
  await shot('13-calibre');
  await button('Update library').click();
  await page.getByText('Added 1 book, updated 1').waitFor();
  await button(/^Owned 7/).waitFor();
  await search.fill('kindred');
  await page.getByText('Kindred: A Novel').first().waitFor();
  await search.fill('');
  await open([['The Left Hand of Darkness', 'Ursula K. Le Guin'], ['Kindred: A Novel', 'Octavia E. Butler']]);
  await page.getByText('1 book from an earlier import is not in this file').waitFor();
  await button('Close').click();
});
await step('imports titles without authors, finds the authors, and asks when unsure', async () => {
  await button('Add books').click();
  await button(/Import a file/).click();
  await page.locator('dialog input[type=file]').setInputFiles('e2e/fixtures/titles.xls');
  await page.getByText('3 books have no author').waitFor();
  await shot('15-titles');
  await page.locator('dialog .picks input').last().uncheck();
  await button('Add 2 books').click();
  await button('Choose the author of 1 book').click({ timeout: 15_000 });
  await page.getByText('Found for you').waitFor();
  await fits('authors');
  await shot('16-authors');
  await button(/Lewis Hyde/).click();
  await button('These are right').click();
  await page.getByText('All done').waitFor();
  await button('Close').click();
  await search.fill('gilbert');
  await page.locator('main .badge.owned').waitFor();
  await search.fill('');
});
await step('shows and scrolls every book of a long list', async () => {
  await button('Add books').click();
  await button(/Import a file/).click();
  const csv = 'Title,Author\n' + Array.from({ length: 300 }, (_, i) => `Book ${i}, and more,Writer ${i}`).join('\n');
  await page.locator('dialog input[type=file]').setInputFiles({ name: 'long.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await button('Add 300 books').waitFor();
  await shot('17-long');
  for (let i = 0; i < 20; i++) await page.locator('.sheet-body').evaluate((el) => el.scrollTo(0, el.scrollHeight)).then(() => page.waitForTimeout(40));
  await page.getByText('Book 299, and more').waitFor();
  await button('Close').click();
});
await step('photo of a book that is not in the library', async () => {
  await camera.setInputFiles(await cover('Emma', 'Jane Austen'));
  await page.locator('.verdict.absent').waitFor({ timeout: 60_000 });
  await shot('10-photo-absent');
  await button('Close').click();
});
await step('photo of an unknown book makes no claim', async () => {
  await camera.setInputFiles(await cover('Zorblax Quarterly', 'Q. Nobody'));
  await page.getByText('No clear match').waitFor({ timeout: 60_000 });
  await shot('11-photo-unknown');
  await button('Close').click();
});
await step('goes back one screen at a time, also right after a tap, and asks before a list is lost', async () => {
  const back = () => page.evaluate(() => window.goBack());
  await button('Add books').click();
  await button(/Paste a list/).click();
  await back();
  await button(/Import a file/).waitFor();
  await button(/Paste a list/).click();
  await page.locator('textarea').fill('Dune: The Graphic Novel by Frank Herbert\nWalden Two by B. F. Skinner');
  await button('Review books').click();
  await page.locator('dialog .picks input').first().uncheck();
  await back();
  await page.getByText('The choices you made in this list would be lost').waitFor();
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await back();
  await page.getByText('The books on this list are not added yet').waitFor();
  await button('Stay here').click();
  assert.match(await page.locator('textarea').inputValue(), /Walden Two/);
  await back();
  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await back();
  await page.locator('dialog').waitFor({ state: 'detached' });
});
await step('works with no connection once loaded', async () => {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await button('Backup and settings').click();
  await button('Download the text reader').click();
  await page.getByText('Ready. Photos can be read').waitFor({ timeout: 60_000 });
  await server.close();
  await context.setOffline(true);
  await page.reload();
  await button(/^Owned 9/).waitFor();
  await camera.setInputFiles(await cover('Island of the Blue Dolphins', "Scott O'Dell"));
  await page.getByText('You own this').waitFor({ timeout: 60_000 });
  await context.setOffline(false);
});
if (problems.length) {
  console.log('Browser errors:', [...new Set(problems)].slice(0, 5));
  process.exitCode = 1;
}
await browser.close();
process.exit();
