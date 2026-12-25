# Personal Library App

Keep track of the books you own and look them up in seconds, so you never buy the same one twice.

It is an Android app. The same code also runs as a web app in a browser. There is no account and no server: your library is saved on your device.

## What it does

**Check whether you own a book**

- Search by title or author. Results appear as you type, and small typing mistakes are forgiven.
- Photograph a book. The app reads the cover, spine or barcode and tells you whether you own it.

**Add books**

- Sort the list by title, author last name or date added.
- Import a Goodreads or StoryGraph export, a CSV file, an Excel file (.xlsx or .xls) or a text list. Missing authors are looked up.
- Import a Calibre library by choosing its `metadata.db` file, or a CSV catalog made by Calibre. Choose the newest copy again later to add new books and take over changes.
- The Android app saves a backup by itself after changes, in `Download/My Library`. It keeps three at most: the newest, and up to two about a week apart.
- Search for a title or author and pick from the suggestions.
- Photograph a shelf. The app reads the spines, looks each one up, and lets you check the list before adding it.

Books you want to read, and books you have read but do not own, are kept on separate lists. A "read" shelf from Goodreads or StoryGraph does not count as owned unless the file says so. Duplicates are skipped, including other editions of the same book.

## Good to know

- **Back up now and then.** Uninstalling the app, or clearing its data, deletes your library. Use the menu at the top right to save a CSV copy. Import that file to restore it or to move to another device.
- **No signal needed in a shop.** Search and photo checks against your library work offline. In a browser, first download the text reader from the same menu (about 45 MB, once).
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

### Android app

`android/` is a small Kotlin app that shows the web app packed inside it. It adds the camera, file picker, saving files and the back button.

```sh
tools/setup-sdk.sh                         # once: install the Android SDK parts
tools/build-apk.sh KEYSTORE OUTPUT_DIR     # build the signed APK
```

Android installs an update over the old app only when both are signed with the same key. The key is not in this repository.

### Where things are

| Folder | Contents |
| --- | --- |
| `src/lib` | Search, duplicate matching, imports, storage, book lookup |
| `src/ocr` | Reads text in photos with PaddleOCR models, in a web worker |
| `src/ui` | Screens |
| `public/ocr` | The models, with their Apache-2.0 license |

An emulator without hardware acceleration cannot show the web page. The camera, file picker and "save as" parts can still be tried there with a debug build: `adb shell am start -n app.library.books/.PhoneTestActivity`, with the results in `adb logcat -s PhoneTest`.

Run the tests by hand before each push: `npm test`, then `npm run build` and `npm run e2e`.
