# Personal Library App

Keep track of the books you own and look them up in seconds, so you never buy the same one twice.

It is a web app that installs on a phone or computer. There is no account and no server: your library is saved in your browser, on your device.

## What it does

**Check whether you own a book**

- Search by title or author. Results appear as you type, and small typing mistakes are forgiven.
- Photograph a book. The app reads the cover, spine or barcode and tells you whether you own it.

**Add books**

- Import a Goodreads or StoryGraph export, a CSV file, an Excel file (.xlsx) or a text list.
- Search for a title or author and pick from the suggestions.
- Photograph a shelf. The app reads the spines, looks each one up, and lets you check the list before adding it.

Books you want but do not own are kept on a separate list, so a "to read" shelf from Goodreads does not count as owned. Duplicates are skipped, including other editions of the same book.

## Good to know

- **Back up now and then.** Clearing your browser's data deletes your library. Use the menu at the top right to save a CSV copy. Import that file to restore it or to move to another device.
- **Before going to a shop**, open the same menu and download the text reader (about 45 MB, once). Checking a photo against your library then works without a signal.
- **Shelf photos** work best with one or two shelves filling the picture. Fancy lettering and very thin spines are often missed. Looking up spines takes a second or two each, because Open Library limits how fast apps may ask.
- **Privacy.** Photos are read on your device and never uploaded. Titles, authors and ISBNs are sent to [Open Library](https://openlibrary.org) to look up new books and covers.

## Development

Needs Node 22 or later.

```sh
npm install
npm run dev      # start a local copy
npm test         # logic tests
npm run build    # type check and build into dist/
npm run e2e      # drive the built app in a browser (first: npx playwright install chromium)
```

| Folder | Contents |
| --- | --- |
| `src/lib` | Search, duplicate matching, imports, storage, book lookup |
| `src/ocr` | Reads text in photos with PaddleOCR models, in a web worker |
| `src/ui` | Screens |
| `public/ocr` | The models, with their Apache-2.0 license |

Every push to `main` is tested and published to GitHub Pages by `.github/workflows/site.yml`.
