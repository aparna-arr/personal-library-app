import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { draftFromFile, draftFromPaste, draftFromTable, draftFromText, ImportError, type ImportDraft, type ShelfGroup } from '../lib/importers';
import { DuplicateFinder } from '../lib/match';
import { lookupIsbn, suggest } from '../lib/openlibrary';
import { identifySpines, loadPhoto, inLibrary, readShelf, type Spine } from '../lib/photo';
import { planAdd, type AddOptions, type AddResult } from '../lib/store';
import type { Book, BookInfo, NewBook, Status } from '../lib/types';
import { AddChoices, Badge } from './App';
import { BookText, Cover, Icon, Leaving, LoadMore, PhotoButton, plural, Progress, readingLabel, Sheet, StatusPicker } from './parts';

export type AddMode = 'menu' | 'title' | 'shelf' | 'file' | 'text';

interface Props {
  mode: AddMode;
  query: string;
  books: Book[];
  /** A shelf photo to start with. */
  photo?: File | undefined;
  guard: { current: (() => boolean) | undefined };
  onAdd: (b: NewBook[], options?: AddOptions) => Promise<AddResult>;
  onClose: () => void;
  onMode: (m: AddMode) => void;
}

/** What a screen has in hand that would be lost by leaving it. */
interface Work {
  unsaved?: string | false;
  /** What a step back within the screen would lose. */
  choices?: string;
  /** Goes back one step within the screen. */
  back?: () => void;
}
type Inner = Props & { work: { current: Work } };

const TITLES: Record<AddMode, string> = {
  menu: 'Add books',
  title: 'Search for a book',
  shelf: 'Photograph a shelf',
  file: 'Import a file',
  text: 'Paste a list',
};

export function AddSheet(props: Props) {
  const { mode, query, guard, onClose, onMode } = props;
  const work = useRef<Work>({});
  const [leaving, setLeaving] = useState<{ text: string; go: () => void }>();
  /** Goes on at once, or asks first when something would be lost. */
  const leave = (go: () => void, text = work.current.unsaved) =>
    text
      ? setLeaving({
          text,
          go: () => {
            setLeaving(undefined);
            go();
          },
        })
      : go();
  const back = () => (work.current.back ? leave(work.current.back, work.current.choices ?? '') : leave(() => onMode('menu')));
  // Before painting, so that a quick press of the back button never acts on the previous screen.
  useLayoutEffect(() => {
    guard.current = () => {
      if (leaving) setLeaving(undefined);
      else if (work.current.back || (mode !== 'menu' && !query)) back();
      else leave(onClose);
      return true;
    };
    return () => {
      guard.current = undefined;
    };
  });
  const inner = { ...props, work };
  return (
    <Sheet
      title={TITLES[mode]}
      onClose={() => leave(onClose)}
      {...(mode !== 'menu' && { onBack: back })}
      question={leaving && <Leaving text={leaving.text} leave="Leave" stay="Stay here" onLeave={leaving.go} onStay={() => setLeaving(undefined)} />}
    >
      {mode === 'menu' && <AddChoices onPick={onMode} />}
      {mode === 'title' && <AddByTitle {...inner} />}
      {mode === 'shelf' && <AddShelf {...inner} />}
      {mode === 'file' && <AddFile {...inner} />}
      {mode === 'text' && <AddText {...inner} />}
    </Sheet>
  );
}

/** Whether adding a book again under this status changes the one in the library. */
const canMove = (from: Status, to: Status) => from !== 'owned' && from !== to;

function AddByTitle({ query: initial, books, onAdd, work }: Inner) {
  const [query, setQuery] = useState(initial);
  const [status, setStatus] = useState<Status>('owned');
  const [found, setFound] = useState<BookInfo[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [manual, setManual] = useState<{ title: string; author: string }>();
  const adding = useRef(new Set<string>());
  /** A second tap while the first is still being saved does nothing. */
  const add = async (book: NewBook) => {
    const key = `${book.title}|${book.author}`;
    if (adding.current.has(key)) return false;
    adding.current.add(key);
    await onAdd([book]);
    adding.current.delete(key);
    return true;
  };
  work.current = manual ? { back: () => setManual(undefined) } : {};
  const finder = useMemo(() => new DuplicateFinder(books), [books]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setFound([]);
      setState('idle');
      return;
    }
    const stop = new AbortController();
    setState('loading');
    const timer = setTimeout(async () => {
      try {
        const results = await suggest(q, stop.signal);
        // Open Library often lists one book several times.
        const unique = new DuplicateFinder<BookInfo>();
        const list = results.filter((b) => !unique.find(b) && (unique.add(b), true));
        if (stop.signal.aborted) return;
        setFound(list);
        setState('done');
      } catch {
        if (stop.signal.aborted) return;
        setFound([]);
        setState('failed');
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [query]);

  if (manual) {
    const typed = { title: manual.title, author: manual.author };
    const twin = finder.find(typed) ?? finder.findMaybe(typed);
    const have = twin && !canMove(twin.status, status) ? twin : undefined;
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!(await add({ title: manual.title.trim(), author: manual.author.trim(), status, ...(have && { separate: true as const }) }))) return;
          setManual(undefined);
          setQuery('');
        }}
      >
        <label class="field">
          Title
          <input required autofocus value={manual.title} onInput={(e) => setManual({ ...manual, title: e.currentTarget.value })} />
        </label>
        <label class="field">
          Author
          <input value={manual.author} onInput={(e) => setManual({ ...manual, author: e.currentTarget.value })} />
        </label>
        <StatusPicker value={status} onChange={setStatus} />
        {have && <p class="hint" role="status">Already in your library: {have.title}{have.author && ` by ${have.author}`}. Add it only if this is another book or a second copy.</p>}
        <div class="row">
          <button type="button" class="secondary" onClick={() => setManual(undefined)}>Back to search</button>
          <button class="primary" disabled={!manual.title.trim()}>{have ? 'Add it anyway' : 'Add book'}</button>
        </div>
      </form>
    );
  }

  return (
    <>
      <div class="search">
        <Icon name="search" />
        <input
          autofocus
          type="search"
          placeholder="Title, author, or both"
          aria-label="Title, author, or both"
          autocomplete="off"
          value={query}
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <StatusPicker value={status} onChange={setStatus} />
      {state === 'loading' && <p class="hint" role="status">Looking for books</p>}
      {state === 'failed' && <p class="error" role="alert">Open Library could not be reached. You can still type the book in yourself.</p>}
      {state === 'done' && !found.length && <p class="hint" role="status">No books found for “{query.trim()}”.</p>}
      <ul class={`books${state === 'loading' ? ' stale' : ''}`}>
        {found.map((b) => {
          const have = finder.find(b);
          const alike = have ? undefined : finder.findMaybe(b);
          return (
            <li key={b.title + b.author}>
              {have && !canMove(have.status, status) ? (
                <div class="book still"><Cover book={b} /><BookText book={b} year /><Badge status={have.status} /></div>
              ) : (
                <button class="book" disabled={state === 'loading'} onClick={() => add({ ...b, status })} aria-label={`Add ${b.title} by ${b.author}`}>
                  <Cover book={b} />
                  <span class="book-text">
                    <BookText book={b} year />
                    {alike && <span class="same">You have: {alike.title}</span>}
                  </span>
                  <span class="add-mark"><Icon name="plus" /></span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <button class="link" onClick={() => setManual({ title: query.trim(), author: '' })}>Type it in myself</button>
    </>
  );
}

function AddFile(props: Inner) {
  const [draft, setDraft] = useState<ImportDraft>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const pick = async (file?: File) => {
    if (!file) return;
    setError('');
    setReading(true);
    try {
      const d = await draftFromFile(file);
      if (d.groups.length || d.table) setDraft(d);
      else setError('No books were found in this file.');
    } catch (e) {
      setError(e instanceof ImportError ? e.message : `This file could not be opened. The reason given was: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setReading(false);
    }
  };
  props.work.current = {};
  if (draft) return <Review {...props} draft={draft} onDraft={setDraft} />;
  if (reading) return <Progress label="Reading your file" />;
  return (
    <>
      <label class="drop" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer?.files[0]); }}>
        <Icon name="file" />
        <strong>Choose a file</strong>
        <small>Excel, CSV, Calibre (metadata.db) or plain text</small>
        <input type="file" accept=".db,.csv,.tsv,.txt,.xlsx,.xls,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" onChange={(e) => pick(e.currentTarget.files?.[0])} />
      </label>
      {error && <p class="error" role="alert">{error}</p>}
      <details>
        <summary>Add or update from Calibre</summary>
        <p>Choose the file named metadata.db in your Calibre library folder. If that folder is not on this device, copy the file over or open it from your cloud storage. A CSV catalog made by Calibre works too.</p>
        <p>To update later, choose the newest copy of the file again. New books are added, changes made in Calibre are copied, and nothing is added twice.</p>
      </details>
      <details>
        <summary>Get your file from Goodreads</summary>
        <p>On the Goodreads website, open My Books, then Import and export, and choose Export Library. Download the file when it is ready.</p>
      </details>
      <details>
        <summary>Get your file from StoryGraph</summary>
        <p>In StoryGraph, open Manage Account and choose Export StoryGraph Library. Download the file when it is ready.</p>
      </details>
    </>
  );
}

function AddText(props: Inner) {
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<ImportDraft>();
  props.work.current = { unsaved: !!text.trim() && 'The books on this list are not added yet.', ...(draft && { back: () => setDraft(undefined) }) };
  if (draft) return <Review {...props} draft={draft} onDraft={setDraft} />;
  return (
    <>
      <label class="field">
        One book on each line
        <textarea autofocus rows={9} value={text} placeholder={'Dune by Frank Herbert\nBeloved - Toni Morrison\nPiranesi'} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
      <button class="primary wide" disabled={!text.trim()} onClick={() => setDraft(draftFromPaste(text))}>Review books</button>
    </>
  );
}

const SOURCES = { goodreads: 'Goodreads export', storygraph: 'StoryGraph export', library: 'My Library backup', calibre: 'Calibre library', table: 'Spreadsheet', text: 'Text list' };

const FIRST = 5;
const MORE = 60;

/** Every book in a group, a few at a time, each with a tick to leave it out. */
function BookList({ books, off, tag, onToggle, open }: { books: ShelfGroup['books']; off: ReadonlySet<object>; tag: (b: object) => string; onToggle?: ((b: object) => void) | undefined; open: boolean }) {
  const [shown, setShown] = useState(open || books.length <= FIRST + 2 ? MORE : FIRST);
  return (
    <>
      <ul class="picks">
        {books.slice(0, shown).map((b, i) => (
          <li key={i}>
            <label>
              {onToggle && <input type="checkbox" checked={!off.has(b)} onChange={() => onToggle(b)} />}
              <BookText book={b} />
              {tag(b) && <span class="tag">{tag(b)}</span>}
            </label>
          </li>
        ))}
      </ul>
      {books.length > shown &&
        (shown === FIRST ? (
          <button class="link" onClick={() => setShown(MORE)}>Show all {books.length.toLocaleString()}</button>
        ) : (
          <LoadMore onVisible={() => setShown((n) => n + MORE)} />
        ))}
    </>
  );
}

/** A list with a tick on each line, shown a part at a time. */
function Picks<T>({ items, checked, onToggle, text }: { items: T[]; checked: (item: T) => boolean; onToggle: (item: T) => void; text: (item: T) => ComponentChildren }) {
  const [shown, setShown] = useState(MORE);
  return (
    <>
      <ul class="picks">
        {items.slice(0, shown).map((item, i) => (
          <li key={i}>
            <label>
              <input type="checkbox" checked={checked(item)} onChange={() => onToggle(item)} />
              {text(item)}
            </label>
          </li>
        ))}
      </ul>
      {items.length > shown && <button class="link" onClick={() => setShown((n) => n + 5 * MORE)}>Show more of {items.length.toLocaleString()}</button>}
    </>
  );
}

const TwoTitles = ({ title, other }: { title: string; other: string }) => (
  <span class="book-text">
    <span class="title">{title}</span>
    <span class="same">{other}</span>
  </span>
);

/** Puts something in a set, or takes it out again. */
const switched = (item: object) => (old: ReadonlySet<object>) => {
  const next = new Set(old);
  if (!next.delete(item)) next.add(item);
  return next;
};

/** Shows what an import will do before it happens. */
function Review({ draft, onDraft: change, onAdd, onClose, books, work }: Inner & { draft: ImportDraft; onDraft: (d: ImportDraft) => void }) {
  const [busy, setBusy] = useState<number>();
  // Choosing the same file again is easy, but choices made here would be lost.
  const touched = useRef(false);
  if (touched.current) {
    work.current.choices = 'The choices you made in this list would be lost.';
    work.current.unsaved ||= 'These books are not added yet, and your choices would be lost.';
  }
  const onDraft = (d: ImportDraft) => {
    touched.current = true;
    change(d);
  };
  const [off, setOff] = useState<ReadonlySet<object>>(new Set());
  const toggle = (book: object) => {
    touched.current = true;
    setOff(switched(book));
  };
  const setStatus = (group: ShelfGroup, status: ShelfGroup['status']) =>
    onDraft({ ...draft, groups: draft.groups.map((g) => (g === group ? { ...g, status } : g)) });
  /** Books that look like one in the library but that the person says are others. */
  const [apart, setApart] = useState<ReadonlySet<object>>(new Set());
  const options = useMemo((): AddOptions => ({ bulk: true, backup: draft.source === 'library' }), [draft.source]);
  const rows = useMemo(
    () => draft.groups.flatMap((g) => (g.status === 'skip' ? [] : g.books.filter((b) => !off.has(b)).map((b) => ({ from: b as object, book: { ...b, status: g.status as Status } as NewBook })))),
    [draft, off],
  );
  const { alike, twice, onlyRead } = useMemo(() => {
    const all = draft.groups.flatMap((g) => (g.status === 'skip' ? [] : g.books.map((b) => ({ from: b as object, book: { ...b, status: g.status as Status } as NewBook }))));
    const { matches, alike: near } = planAdd(books, all.map((r) => r.book), options);
    // A book that another row says is owned stays owned.
    const owned = new Set(matches.flatMap((m, i) => (m && all[i]!.book.status === 'owned' ? [m.book.id] : [])));
    const listed = new Set<string>();
    return {
      alike: all.flatMap((r, i) => (matches[i]?.how === 'maybe' ? [{ ...r, mine: matches[i]!.book }] : [])),
      twice: all.flatMap((r, i) => (near[i] ? [{ ...r, other: near[i]! }] : [])),
      onlyRead: options.backup ? [] : all.flatMap((r, i) => {
        const m = matches[i];
        if (r.book.status !== 'read' || m?.how !== 'same' || m.book.status !== 'owned' || owned.has(m.book.id) || listed.has(m.book.id)) return [];
        listed.add(m.book.id);
        return [{ ...r, mine: m.book }];
      }),
    };
  }, [books, draft, options]);
  /** Owned books to move to "Read, not owned". A book that came from an earlier import of this file is ticked to begin with. */
  const [moves, setMoves] = useState<ReadonlyMap<object, boolean>>(new Map());
  const moving = (o: (typeof onlyRead)[number]) => moves.get(o.from) ?? (!!o.book.addedAt && o.book.addedAt === o.mine.addedAt && !o.mine.calibre && !o.mine.statusChosen);
  const moveAll = (on: boolean) => {
    touched.current = true;
    setMoves(new Map(onlyRead.map((o) => [o.from, on])));
  };
  const leaving = useMemo(() => new Set(onlyRead.filter(moving).map((o) => o.from)), [onlyRead, moves]);
  const list = useMemo(
    () => rows.map((r): NewBook => (apart.has(r.from) ? { ...r.book, separate: true } : leaving.has(r.from) ? { ...r.book, notOwned: true } : r.book)),
    [rows, apart, leaving],
  );
  // Work out what will really change, so the numbers here are the numbers the person ends up with.
  const plan = useMemo(() => planAdd(books, list, options), [books, list, options]);
  const added = plan.added.length + plan.promoted.length;
  const tags = useMemo(() => {
    const bought = new Set(plan.promoted.map((b) => b.id));
    const demoted = new Set(plan.demoted.map((b) => b.id));
    return new Map(
      plan.matches.flatMap((m, i): [object, string][] => (m ? [[rows[i]!.from, m.how === 'repeat' ? 'Repeated' : m.how === 'maybe' ? 'See above' : bought.has(m.book.id) ? 'Now owned' : demoted.has(m.book.id) ? 'See above' : 'Already added']] : [])),
    );
  }, [plan, rows]);
  const count = (tag: string) => [...tags.values()].filter((t) => t === tag).length;
  const have = count('Already added') + plan.demoted.length;
  const repeated = count('Repeated');
  const kept = plan.matches.filter((m, i) => m?.how === 'same' && m.book.status !== 'owned' && m.book.statusChosen && list[i]!.status === 'owned').length;
  const noAuthor = plan.added.filter((b) => !b.author && !b.isbn).length;
  // Importing from Calibre again is an update, so say what it will change.
  const isUpdate = draft.source === 'calibre' && books.some((b) => b.calibre);
  const gone = useMemo(() => {
    const inFile = new Set(draft.groups.flatMap((g) => g.books.map((b) => b.calibre?.id)));
    return isUpdate ? books.filter((b) => b.calibre && !inFile.has(b.calibre.id)).length : 0;
  }, [draft, books]);

  const started = useRef(false);
  const finish = async () => {
    if (started.current) return;
    started.current = true;
    // Lines that hold only an ISBN need their title looked up.
    const bare = list.filter((b) => b.isbn && b.title === `ISBN ${b.isbn}`);
    for (const [i, b] of bare.entries()) {
      setBusy(i / bare.length);
      try {
        const info = await lookupIsbn(b.isbn!);
        if (info) {
          const { otherTitles: _, ownTitle: __, ...plain } = info;
          Object.assign(b, plain);
        }
      } catch {
        break;
      }
    }
    await onAdd(list, options);
    onClose();
  };
  const table = draft.table;
  const choose = (titleColumn: number, authorColumn: number) => onDraft(draftFromTable(table!.rows, { titleColumn, authorColumn }, table!.hiddenRows));

  if (busy !== undefined) return <Progress label="Looking up titles for your ISBNs" fraction={busy} />;
  return (
    <>
      <p class="hint">
        {SOURCES[draft.source]} with {plural(draft.groups.reduce((n, g) => n + (g.status === 'skip' ? 0 : g.books.length), 0), 'book')}.
        {isUpdate && ` ${plural(added, 'new book')}, ${plan.updated.length.toLocaleString()} changed in Calibre.`}
        {gone > 0 && ` ${plural(gone, 'book')} from an earlier import ${gone === 1 ? 'is' : 'are'} not in this file and will stay in your library.`}
        {!isUpdate && have > 0 && ` ${have.toLocaleString()} already in your library, so ${have === 1 ? 'it' : 'they'} will not be added twice.`}
        {!isUpdate && repeated > 0 && ` ${plural(repeated, 'row')} ${repeated === 1 ? 'repeats' : 'repeat'} another book in the file and will be added once.`}
        {kept > 0 && ` ${plural(kept, 'book')} that you marked as not owned ${kept === 1 ? 'stays' : 'stay'} that way.`}
        {noAuthor > 0 && ` ${plural(noAuthor, 'book')} ${noAuthor === 1 ? 'has' : 'have'} no author. The app will look for ${noAuthor === 1 ? 'it' : 'them'} after you add ${noAuthor === 1 ? 'it' : 'them'}, and you can check what it finds.`}
        {draft.unreadable > 0 && ` ${plural(draft.unreadable, 'row')} had no title and will be left out.`}
      </p>
      {table && !table.hasHeader && <p class="hint">No column is called Title, so the app guessed. Check that the list below is right.</p>}
      {table && (
        <div class="row columns">
          <label class="field grow">
            Title is in
            <select value={table.titleColumn} onChange={(e) => choose(Number(e.currentTarget.value), table.authorColumn)}>
              {table.header.map((h, i) => <option key={i} value={i}>{h}</option>)}
            </select>
          </label>
          <label class="field grow">
            Author is in
            <select value={table.authorColumn} onChange={(e) => choose(table.titleColumn, Number(e.currentTarget.value))}>
              <option value={-1}>None</option>
              {table.header.map((h, i) => <option key={i} value={i}>{h}</option>)}
            </select>
          </label>
        </div>
      )}
      {table && table.authorColumn >= 0 && (
        <button class="link" onClick={() => choose(table.authorColumn, table.titleColumn)}>Swap title and author</button>
      )}
      {draft.source === 'text' && draft.groups.some((g) => g.books.some((b) => b.author)) && (
        <button
          class="link"
          onClick={() => onDraft({ ...draft, groups: draft.groups.map((g) => ({ ...g, books: g.books.map((b) => (b.author ? { ...b, title: b.author, author: b.title } : b)) })) })}
        >
          Swap title and author
        </button>
      )}
      {draft.source !== 'library' && draft.groups.some((g) => g.status === 'read') && <p class="hint">Books you have read are not counted as owned, because they may have been borrowed. If you own a whole group, choose “I own these”.</p>}
      {onlyRead.length > 0 && (
        <section class="group">
          <h3>Do you own these? <span>{onlyRead.length.toLocaleString()}</span></h3>
          <p class="hint">Your library says you own these, but this file only says you have read them. Ticked books move to “Read, not owned”. Books you do own should have no tick.</p>
          <div class="row">
            <button class="link" onClick={() => moveAll(true)}>Tick all</button>
            <button class="link" onClick={() => moveAll(false)}>Tick none</button>
          </div>
          <Picks
            items={onlyRead}
            checked={(o) => leaving.has(o.from)}
            onToggle={(o) => {
              touched.current = true;
              setMoves((old) => new Map(old).set(o.from, !leaving.has(o.from)));
            }}
            text={(o) => <BookText book={o.mine} />}
          />
        </section>
      )}
      {alike.length > 0 && (
        <section class="group">
          <h3>You may have these already <span>{alike.length.toLocaleString()}</span></h3>
          <p class="hint">The titles are nearly the same as a book in your library. Tick any that are a different book.</p>
          <Picks
            items={alike}
            checked={(o) => apart.has(o.from)}
            onToggle={(o) => {
              touched.current = true;
              setApart(switched(o.from));
            }}
            text={({ book, mine }) => <TwoTitles title={book.title} other={`You have: ${mine.title}`} />}
          />
        </section>
      )}
      {twice.length > 0 && (
        <section class="group">
          <h3>Is this the same book twice? <span>{twice.length.toLocaleString()}</span></h3>
          <p class="hint">These titles are nearly the same as another one in the file. Remove the tick to leave a book out.</p>
          <Picks items={twice} checked={(o) => !off.has(o.from)} onToggle={(o) => toggle(o.from)} text={({ book, other }) => <TwoTitles title={book.title} other={`Also in the file: ${other.title}`} />} />
        </section>
      )}
      {draft.groups.map((g) => (
        <section class="group" key={g.name}>
          <h3>{g.name} <span>{g.books.length.toLocaleString()}</span></h3>
          <div class="segments four" role="group" aria-label={`Add ${g.name} as`}>
            <button aria-pressed={g.status === 'owned'} onClick={() => setStatus(g, 'owned')}>I own these</button>
            <button aria-pressed={g.status === 'wanted'} onClick={() => setStatus(g, 'wanted')}>Want to read</button>
            <button aria-pressed={g.status === 'read'} onClick={() => setStatus(g, 'read')}>Read, not owned</button>
            <button aria-pressed={g.status === 'skip'} onClick={() => setStatus(g, 'skip')}>Leave out</button>
          </div>
          <BookList books={g.books} off={off} tag={(b) => tags.get(b) ?? ''} onToggle={g.status === 'skip' ? undefined : toggle} open={draft.groups.length === 1} />
        </section>
      ))}
      <div class="stick">
        <button class="primary wide" disabled={!list.length} onClick={finish}>
          {isUpdate || plan.demoted.length || (!added && plan.updated.length) ? 'Update library' : added || !list.length ? `Add ${plural(added, 'book')}` : plan.linked.length ? 'Fill in missing details' : 'Nothing new to add'}
        </button>
      </div>
    </>
  );
}

function AddShelf({ books, photo: first, onAdd, onClose, work }: Inner) {
  const [spines, setSpines] = useState<Spine[]>();
  const [progress, setProgress] = useState<{ label: string; fraction?: number }>();
  const [error, setError] = useState('');
  const [off, setOff] = useState<Set<number>>(new Set());
  const [edited, setEdited] = useState<Map<number, string>>(new Map());
  const stop = useRef(new AbortController());
  useEffect(() => () => stop.current.abort(), []);

  const start = async (file: File) => {
    const { signal } = (stop.current = new AbortController());
    setError('');
    setProgress({ label: 'Looking at your photo' });
    try {
      const photo = await loadPhoto(file, 3000);
      const list = await readShelf(photo, books, (stage, fraction) => setProgress({ label: readingLabel(stage), fraction }), signal);
      if (signal.aborted) return;
      setProgress(undefined);
      if (!list.length) return setError('No titles could be read in this photo. Move closer, so the spines fill the picture.');
      await lookUp(list);
    } catch (e) {
      if (signal.aborted) return;
      setProgress(undefined);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const lookUp = async (list: Spine[]) => {
    const { signal } = stop.current;
    setError('');
    setSpines(list);
    try {
      await identifySpines(list, books, (s) => setSpines((all) => all?.map((x) => (x.id === s.id ? s : x))), signal);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSpines((all) => all?.map((s) => (s.state !== 'waiting' ? s : s.probably ? { ...s, ...inLibrary(s.probably) } : { ...s, state: 'unsure', failed: true })));
    }
  };

  useEffect(() => {
    if (first) void start(first);
  }, []);

  const started = useRef(false);
  work.current = progress || spines?.some((s) => s.state !== 'have') ? { unsaved: 'The books in this photo are not added yet.' } : {};
  if (progress) return <Progress {...progress} />;
  if (!spines) {
    return (
      <>
        <p>Fill the picture with one or two shelves, straight on and in good light. You can check every title before anything is added.</p>
        {error && <p class="error" role="alert">{error}</p>}
        <PhotoButton use="shelf" class="primary wide" camera onPhoto={start}><Icon name="camera" /> Take a photo</PhotoButton>
        <PhotoButton use="shelf" class="secondary wide" onPhoto={start}>Choose a photo</PhotoButton>
      </>
    );
  }

  const waiting = spines.filter((s) => s.state === 'waiting');
  const found = spines.filter((s) => s.state === 'found');
  const have = spines.filter((s) => s.state === 'have');
  const unsure = spines.filter((s) => s.state === 'unsure');
  const failed = unsure.filter((s) => s.failed).length;
  const toggle = (id: number) => setOff((o) => { const n = new Set(o); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const typed = unsure.filter((s) => edited.get(s.id)?.trim());
  const chosen = [
    ...found.filter((s) => !off.has(s.id)).map((s) => ({ id: s.id, book: s.book! })),
    ...typed.flatMap((s) => (draftFromText(edited.get(s.id)!).groups[0]?.books ?? []).slice(0, 1).map((book) => ({ id: s.id, book }))),
  ];
  // Open Library is asked about one spine a second, and often twice.
  const minutes = Math.round((waiting.length * 1.6) / 60);
  const update = (id: number, change: Partial<Spine>) => setSpines((all) => all?.map((s) => (s.id === id ? { ...s, ...change } : s)));
  const add = async () => {
    if (started.current) return;
    started.current = true;
    // Adding what is ready does not stop the search for the rest.
    const more = waiting.length > 0;
    if (!more) stop.current.abort();
    await onAdd(chosen.map(({ book }) => ({ ...book, status: 'owned' as const })));
    if (!more) return onClose();
    for (const { id, book } of chosen) update(id, { state: 'have', book });
    started.current = false;
  };

  return (
    <>
      {waiting.length > 0 && <Progress label={`Looking up ${plural(waiting.length, 'more spine')}`} fraction={1 - waiting.length / spines.length} />}
      {waiting.length > 0 && <p class="hint">{minutes > 0 ? `This takes about ${plural(minutes, 'minute')}. ` : ''}You can add the books that are ready in the meantime.</p>}
      {error && <p class="error" role="alert">{error}</p>}
      {!waiting.length && failed > 0 && (
        <button class="secondary wide" onClick={() => lookUp(spines.map((s) => (s.failed ? { ...s, state: 'waiting', failed: false } : s)))}>
          Look up {plural(failed, 'spine')} again
        </button>
      )}
      {found.length > 0 && (
        <section class="group">
          <h3>Ready to add <span>{found.length}</span></h3>
          <ul class="spines">
            {found.map((s) => (
              <li key={s.id}>
                <label class="spine">
                  <input type="checkbox" checked={!off.has(s.id)} onChange={() => toggle(s.id)} />
                  <span>
                    <img src={s.image} alt={`Spine that reads ${s.text}`} />
                    <BookText book={s.book!} />
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      )}
      {unsure.length > 0 && (
        <section class="group">
          <h3>Could not tell <span>{unsure.length}</span></h3>
          <p class="hint">Fill in any you want to add, as Title by Author. The rest are left out.</p>
          <ul class="spines">
            {unsure.map((s) => (
              <li key={s.id} class="spine-edit">
                <img src={s.image} alt={`Spine that reads ${s.text}`} />
                <div class="row">
                  <input
                    aria-label={`Title and author for the spine that reads ${s.text}`}
                    placeholder={s.text}
                    value={edited.get(s.id) ?? ''}
                    onInput={(e) => { const v = e.currentTarget.value; setEdited((m) => new Map(m).set(s.id, v)); }}
                  />
                  {!edited.get(s.id) && !s.book && <button class="link" onClick={() => setEdited((m) => new Map(m).set(s.id, s.text))}>Use text</button>}
                </div>
                {s.book && !edited.get(s.id) && (
                  <button class="link guess" onClick={() => setEdited((m) => new Map(m).set(s.id, `${s.book!.title}${s.book!.author ? ` by ${s.book!.author}` : ''}`))}>
                    Use {s.book.title}{s.book.author && ` by ${s.book.author}`}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {have.length > 0 && (
        <section class="group">
          <h3>Already in your library <span>{have.length}</span></h3>
          <ul class="spines have">
            {have.map((s) => (
              <li key={s.id} class="spine-edit">
                <img src={s.image} alt={`Spine that reads ${s.text}`} />
                <BookText book={s.book!} />
                <button class="link" aria-label={`The spine that reads ${s.text} is not ${s.book!.title}`} onClick={() => setSpines((all) => all?.map(({ book, probably: _, ...x }) => (x.id === s.id ? { ...x, state: 'unsure' as const } : { ...x, ...(book && { book }) })))}>
                  This is another book
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div class="stick">
        <button class="primary wide" disabled={!chosen.length} onClick={add}>
          {chosen.length ? `Add ${plural(chosen.length, 'book')}` : waiting.length ? 'Looking up books' : 'Nothing to add'}
        </button>
      </div>
    </>
  );
}
