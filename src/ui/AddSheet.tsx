import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { draftFromFile, draftFromPaste, draftFromTable, draftFromText, ImportError, type ImportDraft, type ShelfGroup } from '../lib/importers';
import { DuplicateFinder } from '../lib/match';
import { lookupIsbn, suggest } from '../lib/openlibrary';
import { identifySpines, loadPhoto, readShelf, type Spine } from '../lib/photo';
import { planAdd, type AddResult } from '../lib/store';
import type { Book, BookInfo, NewBook, Status } from '../lib/types';
import { AddChoices, Badge } from './App';
import { BookText, Cover, Icon, LoadMore, PhotoButton, plural, Progress, readingLabel, Sheet, StatusPicker } from './parts';

export type AddMode = 'menu' | 'title' | 'shelf' | 'file' | 'text';

interface Props {
  mode: AddMode;
  query: string;
  books: Book[];
  onAdd: (b: NewBook[]) => Promise<AddResult>;
  onClose: () => void;
  onMode: (m: AddMode) => void;
}

const TITLES: Record<AddMode, string> = {
  menu: 'Add books',
  title: 'Search for a book',
  shelf: 'Photograph a shelf',
  file: 'Import a file',
  text: 'Paste a list',
};

export function AddSheet(props: Props) {
  const { mode, onClose, onMode } = props;
  return (
    <Sheet title={TITLES[mode]} onClose={onClose} {...(mode !== 'menu' && { onBack: () => onMode('menu') })}>
      {mode === 'menu' && <AddChoices onPick={onMode} />}
      {mode === 'title' && <AddByTitle {...props} />}
      {mode === 'shelf' && <AddShelf {...props} />}
      {mode === 'file' && <AddFile {...props} />}
      {mode === 'text' && <AddText {...props} />}
    </Sheet>
  );
}

function AddByTitle({ query: initial, books, onAdd }: Props) {
  const [query, setQuery] = useState(initial);
  const [status, setStatus] = useState<Status>('owned');
  const [found, setFound] = useState<BookInfo[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const [manual, setManual] = useState<{ title: string; author: string }>();
  const input = useRef<HTMLInputElement>(null);
  const finder = useMemo(() => new DuplicateFinder(books), [books]);

  useEffect(() => input.current?.focus(), []);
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
    return (
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onAdd([{ title: manual.title.trim(), author: manual.author.trim(), status }]);
          setManual(undefined);
          setQuery('');
        }}
      >
        <label class="field">
          Title
          <input required value={manual.title} onInput={(e) => setManual({ ...manual, title: e.currentTarget.value })} />
        </label>
        <label class="field">
          Author
          <input value={manual.author} onInput={(e) => setManual({ ...manual, author: e.currentTarget.value })} />
        </label>
        <StatusPicker value={status} onChange={setStatus} />
        <div class="row">
          <button type="button" class="secondary" onClick={() => setManual(undefined)}>Back to search</button>
          <button class="primary" disabled={!manual.title.trim()}>Add book</button>
        </div>
      </form>
    );
  }

  return (
    <>
      <div class="search">
        <Icon name="search" />
        <input
          ref={input}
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
          return (
            <li key={b.title + b.author}>
              {have && !(have.status === 'wanted' && status === 'owned') ? (
                <div class="book still"><Cover book={b} /><BookText book={b} year /><Badge status={have.status} /></div>
              ) : (
                <button class="book" disabled={state === 'loading'} onClick={() => onAdd([{ ...b, status }])} aria-label={`Add ${b.title} by ${b.author}`}>
                  <Cover book={b} />
                  <BookText book={b} year />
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

function AddFile(props: Props) {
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

function AddText(props: Props) {
  const [text, setText] = useState('');
  const [draft, setDraft] = useState<ImportDraft>();
  if (draft) return <Review {...props} draft={draft} onDraft={setDraft} />;
  return (
    <>
      <label class="field">
        One book on each line
        <textarea rows={9} value={text} placeholder={'Dune by Frank Herbert\nBeloved - Toni Morrison\nPiranesi'} onInput={(e) => setText(e.currentTarget.value)} />
      </label>
      <button class="primary wide" disabled={!text.trim()} onClick={() => setDraft(draftFromPaste(text))}>Review books</button>
    </>
  );
}

const SOURCES = { goodreads: 'Goodreads export', storygraph: 'StoryGraph export', library: 'My Library backup', calibre: 'Calibre library', table: 'Spreadsheet', text: 'Text list' };

const FIRST = 5;
const MORE = 60;

/** Every book in a group, a few at a time, each with a tick to leave it out. */
function BookList({ books, off, onToggle, open }: { books: ShelfGroup['books']; off: ReadonlySet<object>; onToggle?: ((b: object) => void) | undefined; open: boolean }) {
  const [shown, setShown] = useState(open || books.length <= FIRST + 2 ? MORE : FIRST);
  return (
    <>
      <ul class="picks">
        {books.slice(0, shown).map((b, i) => (
          <li key={i}>
            <label>
              {onToggle && <input type="checkbox" checked={!off.has(b)} onChange={() => onToggle(b)} />}
              <BookText book={b} />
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

/** Shows what an import will do before it happens. */
function Review({ draft, onDraft, onAdd, onClose, books }: Props & { draft: ImportDraft; onDraft: (d: ImportDraft) => void }) {
  const [busy, setBusy] = useState<number>();
  const [off, setOff] = useState<ReadonlySet<object>>(new Set());
  const toggle = (book: object) =>
    setOff((old) => {
      const next = new Set(old);
      if (!next.delete(book)) next.add(book);
      return next;
    });
  const setStatus = (group: ShelfGroup, status: ShelfGroup['status']) =>
    onDraft({ ...draft, groups: draft.groups.map((g) => (g === group ? { ...g, status } : g)) });
  const list = useMemo(
    () => draft.groups.flatMap((g) => (g.status === 'skip' ? [] : g.books.filter((b) => !off.has(b)).map((b): NewBook => ({ ...b, status: g.status as Status })))),
    [draft, off],
  );
  // Work out what will really change, so the numbers here are the numbers the person ends up with.
  const plan = useMemo(() => planAdd(books, list), [books, list]);
  const added = plan.added.length + plan.promoted.length;
  const have = useMemo(() => {
    const finder = new DuplicateFinder(books);
    return list.filter((b) => finder.find(b)).length - plan.promoted.length;
  }, [books, list, plan]);
  const repeated = list.length - have - added;
  const noAuthor = plan.added.filter((b) => !b.author && !b.isbn).length;
  // Importing from Calibre again is an update, so say what it will change.
  const isUpdate = draft.source === 'calibre' && books.some((b) => b.calibre);
  const gone = useMemo(() => {
    const inFile = new Set(draft.groups.flatMap((g) => g.books.map((b) => b.calibre?.id)));
    return isUpdate ? books.filter((b) => b.calibre && !inFile.has(b.calibre.id)).length : 0;
  }, [draft, books]);

  const finish = async () => {
    // Lines that hold only an ISBN need their title looked up.
    const bare = list.filter((b) => b.isbn && b.title === `ISBN ${b.isbn}`);
    for (const [i, b] of bare.entries()) {
      setBusy(i / bare.length);
      try {
        const info = await lookupIsbn(b.isbn!);
        if (info) Object.assign(b, info);
      } catch {
        break;
      }
    }
    await onAdd(list);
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
      {draft.groups.map((g) => (
        <section class="group" key={g.name}>
          <h3>{g.name} <span>{g.books.length.toLocaleString()}</span></h3>
          <div class="segments" role="group" aria-label={`Add ${g.name} as`}>
            <button aria-pressed={g.status === 'owned'} onClick={() => setStatus(g, 'owned')}>I own these</button>
            <button aria-pressed={g.status === 'wanted'} onClick={() => setStatus(g, 'wanted')}>Want to read</button>
            <button aria-pressed={g.status === 'skip'} onClick={() => setStatus(g, 'skip')}>Leave out</button>
          </div>
          <BookList books={g.books} off={off} onToggle={g.status === 'skip' ? undefined : toggle} open={draft.groups.length === 1} />
        </section>
      ))}
<div class="stick">
        <button class="primary wide" disabled={!list.length} onClick={finish}>
          {isUpdate ? 'Update library' : added || !list.length ? `Add ${plural(added, 'book')}` : 'Nothing new to add'}
        </button>
      </div>
    </>
  );
}

function AddShelf({ books, onAdd, onClose }: Props) {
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
      const list = await readShelf(photo, books, (stage, fraction) => setProgress({ label: readingLabel(stage), fraction }));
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
      setSpines((all) => all?.map((s) => (s.state === 'waiting' ? { ...s, state: 'unsure', failed: true } : s)));
    }
  };

  if (progress) return <Progress {...progress} />;
  if (!spines) {
    return (
      <>
        <p>Fill the picture with one or two shelves, straight on and in good light. You can check every title before anything is added.</p>
        {error && <p class="error" role="alert">{error}</p>}
        <PhotoButton class="primary wide" camera onPhoto={start}><Icon name="camera" /> Take a photo</PhotoButton>
        <PhotoButton class="secondary wide" onPhoto={start}>Choose a photo</PhotoButton>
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
  const picked: NewBook[] = [
    ...found.filter((s) => !off.has(s.id)).map((s) => ({ ...s.book!, status: 'owned' as const })),
    ...typed.flatMap((s) => draftFromText(edited.get(s.id)!).groups[0]?.books ?? []).map((b) => ({ ...b, status: 'owned' as const })),
  ];

  return (
    <>
      {waiting.length > 0 && <Progress label={`Looking up ${plural(waiting.length, 'more spine')}`} fraction={1 - waiting.length / spines.length} />}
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
          <ul class="sample">{have.map((s) => <li key={s.id}><strong>{s.book!.title}</strong>{s.book!.author && ` by ${s.book!.author}`}</li>)}</ul>
        </section>
      )}
      <div class="stick">
        <button class="primary wide" disabled={!picked.length} onClick={async () => { stop.current.abort(); await onAdd(picked); onClose(); }}>
          {picked.length ? `Add ${plural(picked.length, 'book')}` : waiting.length ? 'Looking up books' : 'Nothing to add'}
        </button>
      </div>
    </>
  );
}
