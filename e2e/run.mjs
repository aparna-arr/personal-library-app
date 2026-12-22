// Drives the built app in a phone-sized browser. Usage: npm run build && npm run e2e
// Set SHOTS to a folder to save screenshots. Open Library is replaced by a small stand-in.
import { chromium } from 'playwright';
import { preview } from 'vite';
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
  { title: 'Emma', author_name: ['Jane Austen'], first_publish_year: 1815 },
];
await context.route('https://covers.openlibrary.org/**', (r) => r.abort());
await context.route('https://openlibrary.org/**', (r) => {
  const q = new URL(r.request().url()).searchParams.get('q').toLowerCase().replace('*', '');
  const docs = CATALOG.filter((d) => q.split(' ').every((w) => `${d.title} ${d.author_name}`.toLowerCase().includes(w)));
  return r.fulfill({ json: { docs }, headers: { 'access-control-allow-origin': '*' } });
});

const GOODREADS = `Book Id,Title,Author,Additional Authors,ISBN,ISBN13,Year Published,Original Publication Year,Exclusive Shelf,Owned Copies
1,"Dune (Dune, #1)",Frank Herbert,,"=""0441013597""","=""9780441013593""",2005,1965,read,0
2,The Left Hand of Darkness,Ursula K. Le Guin,,,,,1969,read,1
3,Beloved,Toni Morrison,,,,,1987,to-read,0
4,Island of the Blue Dolphins,Scott O'Dell,,,,,1960,read,0
5,Les Misérables,Victor Hugo,,,,,1862,read,0`;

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
await step('imports a Goodreads file, keeping wanted books apart', async () => {
  await button('Import a file').click();
  await page.locator('dialog input[type=file]').setInputFiles({ name: 'goodreads_library_export.csv', mimeType: 'text/csv', buffer: Buffer.from(GOODREADS) });
  await page.getByText('Goodreads export with 5 books').waitFor();
  await shot('2-import');
  await button('Add 5 books').click();
  await page.getByText('Added 5 books').waitFor();
  await button('Owned 4').waitFor();
  await button('Want to read 1').waitFor();
  await fits('library');
  await shot('3-library');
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
  await button('Add 3 books').click();
  await page.getByText('Added 2 books. 1 already in your library').waitFor();
  await button('Undo').click();
  await search.fill('middlemarch');
  await page.getByText('Not in your library').waitFor();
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
  await button('Owned 5').waitFor();
  await button('Backup and settings').click();
  await shot('8-settings');
  const [file] = await Promise.all([page.waitForEvent('download'), button('Save 6 books as CSV').click()]);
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
  await button('Owned 5').waitFor();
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
