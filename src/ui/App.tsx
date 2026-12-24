import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { DuplicateFinder } from '../lib/match';
import { LibraryIndex } from '../lib/search';
import { sortBooks, SORTS, type SortBy } from '../lib/sort';
import type { AddOptions, AddResult, LibraryStore } from '../lib/store';
import { toIsbn13 } from '../lib/text';
import type { Book, NewBook, Status } from '../lib/types';
import { AuthorsSheet, useAuthorLookup } from './Authors';
import { AddSheet, type AddMode } from './AddSheet';
import { lostPhoto, useBackup } from '../platform';
import { BookSheet } from './BookSheet';
import { CheckSheet } from './CheckSheet';
import { SettingsSheet } from './SettingsSheet';
import { BookText, Cover, Icon, LoadMore, PhotoButton, plural } from './parts';

type Open =
  | { sheet: 'add'; mode: AddMode; query?: string; photo?: File }
  | { sheet: 'check'; file: File }
  | { sheet: 'book'; id: string }
  | { sheet: 'authors' }
  | { sheet: 'settings' };

interface Toast {
  text: string;
  undo?: () => Promise<void>;
}

const PAGE = 120;
const SORT_KEY = 'sort-by';

function savedSort(): SortBy {
  const saved = localStorage.getItem(SORT_KEY);
  return saved && Object.hasOwn(SORTS, saved) ? (saved as SortBy) : 'title';
}

export function App({ store }: { store: LibraryStore }) {
  const [books, setBooks] = useState<Book[]>();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Status>('owned');
  const [sortBy, setSortBy] = useState<SortBy>(savedSort);
  const [open, setOpen] = useState<Open>();
  const [toast, setToast] = useState<Toast>();
  const [shown, setShown] = useState(PAGE);
  const input = useRef<HTMLInputElement>(null);
  const guard = useRef<(() => boolean) | undefined>(undefined);
  const bar = useRef<HTMLElement>(null);

  const reload = useCallback(async () => setBooks(await store.all()), [store]);
  useEffect(() => void reload(), [reload]);
  // Undo cannot be reached while a panel is open, so the time starts again when it closes.
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(undefined), toast.undo ? 10_000 : 6000);
    return () => clearTimeout(timer);
  }, [toast, !open]);

  useEffect(() => {
    const resume = () =>
      void lostPhoto().then(
        (p) => p && setOpen(p.use === 'shelf' ? { sheet: 'add', mode: 'shelf', photo: p.file } : { sheet: 'check', file: p.file }),
        () => setToast({ text: 'The photo was lost. Take it again.' }),
      );
    window.photoArrived = resume;
    resume();
  }, []);

  // Searches the person is waiting for go first.
  const authors = useAuthorLookup(store, books, reload, open?.sheet === 'add' || open?.sheet === 'check');
  useBackup(books);
  const index = useMemo(() => new LibraryIndex(books ?? []), [books]);
  const searching = query.trim().length > 0;
  const { books: results, sure } = useMemo(() => index.find(query), [index, query]);
  const isIsbn = /^[\d\sXx-]{10,17}$/.test(query.trim()) && !!toIsbn13(query);
  const near = useMemo(() => (searching && !results.length ? index.near(query) : []), [index, query, results]);
  const sorted = useMemo(() => sortBooks(books ?? [], sortBy), [books, sortBy]);
  // Search results stay in order of how well they match.
  const visible = searching ? results : sorted.filter((b) => b.status === filter);
  const count = (s: Status) => index.all.filter((b) => b.status === s).length;
  useEffect(() => setShown(PAGE), [query, filter, sortBy]);

  // Clearing a search returns to the same place in the list.
  const place = useRef({ y: 0, shown: PAGE });
  const search = (next: string) => {
    if (!searching && next.trim()) place.current = { y: scrollY, shown };
    setQuery(next);
    if (!next.trim() && searching) setReturning(true);
  };
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (!returning) return;
    if (shown < place.current.shown) return setShown(place.current.shown);
    scrollTo(0, place.current.y);
    setReturning(false);
  }, [returning, shown]);

  const add = async (incoming: NewBook[], options?: AddOptions): Promise<AddResult> => {
    const before = new Map((books ?? []).map((b) => [b.id, b]));
    const result = await store.add(incoming, options);
    // Ask the browser not to clear the library when space runs low.
    void navigator.storage?.persist?.();
    await reload();
    const changed = result.added.length + result.promoted.length;
    const updated = result.updated.length;
    const moved = result.demoted.length;
    const filled = !changed && !updated && !moved ? result.linked.length : 0;
    setToast({
      text: moved
        ? `Moved ${plural(moved, 'book')} to Read, not owned${changed ? `, added ${changed.toLocaleString()}` : ''}`
        : changed
        ? incoming.length === 1
          ? `Added ${incoming[0]!.title}${{ owned: '', wanted: ' to Want to read', read: ' to Read, not owned' }[incoming[0]!.status]}`
          : `Added ${plural(changed, 'book')}${updated ? `, updated ${updated.toLocaleString()}` : ''}${result.skipped ? `. ${result.skipped.toLocaleString()} ${before.size ? 'already in your library' : 'repeated'}` : ''}`
        : updated
          ? `Updated ${plural(updated, 'book')}`
          : filled && options?.bulk
          ? `Filled in missing details of ${plural(filled, 'book')}`
          : incoming.length === 1
          ? 'That book is already in your library'
          : 'All of these are already in your library',
      ...((changed || updated || moved || filled) && {
        undo: async () => {
          await store.remove(result.added.map((b) => b.id));
          await store.put([...result.promoted, ...result.demoted, ...result.updated, ...result.linked].map((b) => before.get(b.id)!).filter(Boolean));
          await reload();
        },
      }),
    });
    return result;
  };

  const save = async (book: Book) => {
    // Undoing an earlier step now could undo this one too.
    setToast(undefined);
    await store.put([book]);
    await reload();
    const twin = new DuplicateFinder((books ?? []).filter((b) => b.id !== book.id)).find(book);
    if (twin) setToast({ text: `You also have ${twin.title} in your library` });
  };

  const saveAll = async (changed: Book[]) => {
    await store.put(changed);
    await reload();
  };

  const removeAll = async () => {
    const all = await store.all();
    await store.remove(all.map((b) => b.id));
    await reload();
    setOpen(undefined);
    setToast({ text: `Removed ${plural(all.length, 'book')}`, undo: () => saveAll(all) });
  };

  const remove = async (book: Book) => {
    await store.remove([book.id]);
    await reload();
    setOpen(undefined);
    setToast({ text: `Removed ${book.title}`, undo: () => save(book) });
  };

  // Messages sit above the buttons, which grow with the text size of the phone.
  useEffect(() => {
    if (!bar.current) return;
    const watch = new ResizeObserver(() => document.documentElement.style.setProperty('--bar', `${bar.current?.offsetHeight ?? 82}px`));
    watch.observe(bar.current);
    return () => watch.disconnect();
  }, [!books?.length]);

  // Set before the screen is painted, so a quick press of the back button never acts on the previous screen.
  useLayoutEffect(() => {
    window.goBack = () => {
      if (guard.current?.()) return true;
      if (open) setOpen(open.sheet === 'add' && open.mode !== 'menu' && !open.query ? { sheet: 'add', mode: 'menu' } : undefined);
      else if (query) search('');
      else return false;
      return true;
    };
  }, [open, query]);

  const check = (file: File) => setOpen({ sheet: 'check', file });
  if (!books) return null;
  const close = () => setOpen(undefined);
  const openBook = open?.sheet === 'book' ? books.find((b) => b.id === open.id) : undefined;

  return (
    <>
      <main>
        <div class="top">
          <div class="heading">
            <h1>Do I own it?</h1>
            <button class="round" aria-label="Backup and settings" onClick={() => setOpen({ sheet: 'settings' })}>
              <Icon name="more" />
            </button>
          </div>
          <div class="search">
            <Icon name="search" />
            <input
              ref={input}
              type="search"
              placeholder="Title or author"
              aria-label="Search your library by title or author"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              enterkeyhint="search"
              value={query}
              onInput={(e) => search(e.currentTarget.value)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            {searching && (
              <button
                class="round"
                aria-label="Clear search"
                onClick={() => {
                  search('');
                  input.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
        </div>

        {books.length === 0 && !searching ? (
          <section class="empty">
            <h2>Start with the books you have</h2>
            <p>Bring in a list you already keep, or photograph a shelf. Your library stays on this device.</p>
            <AddChoices onPick={(mode) => setOpen({ sheet: 'add', mode })} />
          </section>
        ) : (
          <>
            {searching ? (
              <p class="count" role="status">
                {!visible.length ? '' : sure ? plural(visible.length, 'match', 'matches') : `No exact match for “${query.trim()}”. Did you mean:`}
              </p>
            ) : (
              <div class="filters" role="group" aria-label="Show">
                <button aria-pressed={filter === 'owned'} onClick={() => setFilter('owned')}>
                  Owned <span>{count('owned').toLocaleString()}</span>
                </button>
                <button aria-pressed={filter === 'wanted'} onClick={() => setFilter('wanted')}>
                  Want to read <span>{count('wanted').toLocaleString()}</span>
                </button>
                {(count('read') > 0 || filter === 'read') && (
                  <button aria-pressed={filter === 'read'} onClick={() => setFilter('read')}>
                    Read, not owned <span>{count('read').toLocaleString()}</span>
                  </button>
                )}
              </div>
            )}
            {!searching && authors.note && (
              <button class="notice" onClick={() => setOpen({ sheet: 'authors' })}>
                <span>{authors.note}</span>
                <Icon name="next" />
              </button>
            )}
            {!searching && visible.length > 1 && (
              <label class="sort">
                Sort by
                <select
                  value={sortBy}
                  onChange={(e) => {
                    const next = e.currentTarget.value as SortBy;
                    setSortBy(next);
                    localStorage.setItem(SORT_KEY, next);
                  }}
                >
                  {Object.entries(SORTS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
                </select>
              </label>
            )}
            {visible.length > 0 && (
              <ul class="books">
                {visible.slice(0, shown).map((b) => (
                  <li key={b.id}>
                    <button class="book" onClick={() => setOpen({ sheet: 'book', id: b.id })}>
                      <Cover book={b} />
                      <BookText book={b} />
                      {searching && <Badge status={b.status} />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {searching && !sure && visible.length > 0 && (
              <button class="link" onClick={() => setOpen({ sheet: 'add', mode: 'title', query: query.trim() })}>None of these. Add “{query.trim()}”</button>
            )}
            {visible.length > shown && <LoadMore onVisible={() => setShown((n) => n + PAGE)} />}
            {!visible.length &&
              (searching ? (
                <section class="none">
                  <h2>{isIsbn ? 'No book with this ISBN' : 'Not in your library'}</h2>
                  <p>{isIsbn ? 'None of your books has this ISBN. Many lists come without ISBNs, so search for the title too.' : `Nothing in your library matches “${query.trim()}”.`}</p>
                  <button class="primary" onClick={() => setOpen({ sheet: 'add', mode: 'title', query: query.trim() })}>
                    <Icon name="plus" /> Add this book
                  </button>
                  {near.length > 0 && (
                    <div class="near">
                      <h3>Close to what you typed</h3>
                      <ul class="books">
                        {near.map((b) => (
                          <li key={b.id}>
                            <button class="book" onClick={() => setOpen({ sheet: 'book', id: b.id })}>
                              <Cover book={b} />
                              <BookText book={b} />
                              <Badge status={b.status} />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              ) : (
                <section class="none">
                  <p>{{ owned: 'You have not added any books you own yet.', wanted: 'Books you want to read but do not own show up here.', read: 'Books you have read but do not own show up here.' }[filter]}</p>
                </section>
              ))}
          </>
        )}
      </main>

      {/* An empty library already shows every way to add books. */}
      {books.length > 0 && (
        <nav class="actions" ref={bar} aria-label="Actions">
          <PhotoButton use="check" class="action strong" camera onPhoto={check}>
            <Icon name="camera" /> Check a book
          </PhotoButton>
          <button class="action" onClick={() => setOpen({ sheet: 'add', mode: 'menu' })}>
            <Icon name="plus" /> Add books
          </button>
        </nav>
      )}

      {open?.sheet === 'add' && (
        <AddSheet
          key={open.mode + (open.query ?? '')}
          mode={open.mode}
          query={open.query ?? ''}
          photo={open.photo}
          guard={guard}
          books={books}
          onAdd={add}
          onClose={close}
          onMode={(mode) => setOpen({ sheet: 'add', mode })}
        />
      )}
      {open?.sheet === 'check' && (
        <CheckSheet
          key={open.file.name + open.file.lastModified + open.file.size}
          file={open.file}
          books={books}
          onAdd={add}
          onClose={close}
          onRetry={check}
          onSearch={(q) => {
            setQuery(q);
            close();
          }}
        />
      )}
      {openBook && <BookSheet key={openBook.id} book={openBook} onSave={save} onRemove={remove} onClose={close} guard={guard} />}
      {open?.sheet === 'authors' && <AuthorsSheet books={books} note={authors.waiting} onSave={saveAll} onClose={close} />}
      {open?.sheet === 'settings' && <SettingsSheet books={books} onRemoveAll={removeAll} onClose={close} />}

      {toast && (
        <div class="toast" role="status" popover="manual" ref={(el) => {
            if (el?.isConnected && el.showPopover && !el.matches(':popover-open')) el.showPopover();
          }}>
          <span>{toast.text}</span>
          {/* A sheet blocks everything behind it, so an Undo button there would not respond. */}
          {toast.undo && !open && (
            <button
              onClick={async () => {
                await toast.undo!();
                setToast(undefined);
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </>
  );
}

export const Badge = ({ status }: { status: Status }) => (
  <span class={`badge ${status}`}>
    {status === 'owned' && <Icon name="check" />}
    {{ owned: 'Owned', wanted: 'Not owned, on your list', read: 'Not owned, but read' }[status]}
  </span>
);

export function AddChoices({ onPick }: { onPick: (mode: AddMode) => void }) {
  const choices: [AddMode, Parameters<typeof Icon>[0]['name'], string, string][] = [
    ['title', 'search', 'Search for a book', 'Type a title or author and pick from the suggestions'],
    ['shelf', 'shelf', 'Photograph a shelf', 'Adds every spine it can read'],
    ['file', 'file', 'Import a file', 'Goodreads, StoryGraph, Calibre, CSV or Excel'],
    ['text', 'list', 'Paste a list', 'One book on each line'],
  ];
  return (
    <ul class="choices">
      {choices.map(([mode, icon, title, detail]) => (
        <li key={mode}>
          <button onClick={() => onPick(mode)}>
            <Icon name={icon} />
            <span>
              <strong>{title}</strong>
              <small>{detail}</small>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
