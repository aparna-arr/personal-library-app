import { useEffect, useRef, useState } from 'preact/hooks';
import { chooseAuthor } from '../lib/authors';
import { lookupIsbn, searchTitle } from '../lib/openlibrary';
import type { LibraryStore } from '../lib/store';
import type { Book, BookInfo } from '../lib/types';
import { plural, Sheet } from './parts';

const RETRY = 60_000;
const needsLookup = (b: Book) => !b.author && !b.authorLookup;
const needsChoice = (b: Book) => !b.author && (b.authorLookup?.state === 'unsure' || b.authorLookup?.state === 'unknown');
const needsCheck = (b: Book) => !!b.author && b.authorLookup?.state === 'found';

const withAuthor = (book: Book, info: BookInfo): Book => ({
  ...book,
  author: info.author,
  ...(!book.year && info.year && { year: info.year }),
  ...(!book.coverId && info.coverId && { coverId: info.coverId }),
});

/** Finds missing authors one by one while the app is open, and goes on where it stopped next time. */
export function useAuthorLookup(store: LibraryStore, books: Book[] | undefined, reload: () => Promise<void>, paused: boolean) {
  const [failed, setFailed] = useState(false);
  const next = failed || paused ? undefined : books?.find(needsLookup);

  useEffect(() => {
    if (!next) return;
    const stop = new AbortController();
    void (async () => {
      try {
        const byIsbn = next.isbn ? await lookupIsbn(next.isbn, stop.signal) : undefined;
        const result = byIsbn?.author ? { state: 'found' as const, options: [byIsbn] } : chooseAuthor(next.title, await searchTitle(next.title, stop.signal));
        // The book may have been edited or removed in the meantime.
        const now = await store.get(next.id);
        if (stop.signal.aborted) return;
        if (now && needsLookup(now) && now.title === next.title) {
          const book = { ...now, authorLookup: result };
          await store.put([result.state === 'found' ? withAuthor(book, result.options[0]!) : book]);
        }
        await reload();
      } catch {
        if (!stop.signal.aborted) setFailed(true);
      }
    })();
    return () => stop.abort();
  }, [next?.id, next?.title]);

  useEffect(() => {
    if (!failed) return;
    const again = () => setFailed(false);
    const timer = setTimeout(again, RETRY);
    addEventListener('online', again);
    return () => {
      clearTimeout(timer);
      removeEventListener('online', again);
    };
  }, [failed]);

  const left = books?.filter(needsLookup).length ?? 0;
  const choose = books?.filter(needsChoice).length ?? 0;
  const check = books?.filter(needsCheck).length ?? 0;
  const waiting = !left
    ? ''
    : failed
      ? `Open Library cannot be reached. The app will look for ${plural(left, 'more author')} when it can.`
      : `Looking for authors, ${left.toLocaleString()} to go`;
  const note = choose ? `Choose the author of ${plural(choose, 'book')}` : waiting || (check ? `Check ${plural(check, 'author')} the app found` : '');
  return { note, waiting };
}

export function AuthorsSheet({ books, note, onSave, onClose }: { books: Book[]; note: string; onSave: (b: Book[]) => Promise<void>; onClose: () => void }) {
  const choose = books.filter(needsChoice);
  const check = books.filter(needsCheck);
  const [changing, setChanging] = useState<string>();
  const settle = (book: Book, info?: BookInfo) => {
    setChanging(undefined);
    return onSave([{ ...(info ? withAuthor(book, info) : book), authorLookup: { state: 'checked', options: [] } }]);
  };
  const changeTo = (book: Book, info: BookInfo) => {
    // The year and cover belonged to the wrong book.
    const { year: _year, coverId: _coverId, ...rest } = book;
    return settle(rest, info);
  };
  return (
    <Sheet title="Missing authors" onClose={onClose}>
      {note && <p class="hint" role="status">{note}</p>}
      {!note && !choose.length && !check.length && <p class="good" role="status">All done. No authors to check.</p>}
      {choose.length > 0 && (
        <section>
          <h3>Choose the author</h3>
          {choose.slice(0, 50).map((b) => (
            <Choice key={b.id} book={b} onPick={(info) => settle(b, info)} onSkip={() => settle(b)} skip="Leave without an author" />
          ))}
        </section>
      )}
      {check.length > 0 && (
        <section>
          <h3>Found for you</h3>
          <p class="hint">These come from Open Library. Change any that are wrong.</p>
          {check.slice(0, 200).map((b) =>
            changing === b.id ? (
              <Choice key={b.id} book={b} onPick={(info) => changeTo(b, info)} onSkip={() => setChanging(undefined)} skip="Cancel" />
            ) : (
              <div class="choose row" key={b.id}>
                <span><strong>{b.title}</strong><br />{b.author}</span>
                <button class="link" aria-label={`Change the author of ${b.title}`} onClick={() => setChanging(b.id)}>Change</button>
              </div>
            ),
          )}
          <div class="stick">
            <button class="primary wide" onClick={() => onSave(check.slice(0, 200).map((b) => ({ ...b, authorLookup: { state: 'checked', options: [] } })))}>
              These are right
            </button>
          </div>
        </section>
      )}
    </Sheet>
  );
}

function Choice({ book, onPick, onSkip, skip }: { book: Book; onPick: (b: BookInfo) => void; onSkip: () => void; skip: string }) {
  const input = useRef<HTMLInputElement>(null);
  const options = book.authorLookup?.options ?? [];
  return (
    <div class="choose">
      <strong>{book.title}</strong>
      {!options.length && <p class="hint">No book with this title was found.</p>}
      {options.map((o) => (
        <button class="option" key={o.author} onClick={() => onPick(o)}>
          {o.author} {o.year && <small>{o.year}</small>}
        </button>
      ))}
      <form
        class="row"
        onSubmit={(e) => {
          e.preventDefault();
          const author = input.current!.value.trim();
          if (author) onPick({ title: book.title, author });
        }}
      >
        <label class="field grow">
          {options.length ? 'Someone else' : 'Author'}
          <input ref={input} autocomplete="off" />
        </label>
        <button class="secondary">Save</button>
      </form>
      <button class="link" onClick={onSkip}>{skip}</button>
    </div>
  );
}
