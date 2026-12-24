import { useEffect, useRef, useState } from 'preact/hooks';
import { checkBook, loadPhoto, type CheckResult } from '../lib/photo';
import type { AddResult } from '../lib/store';
import type { Book, BookInfo, NewBook, Status } from '../lib/types';
import { Badge } from './App';
import { BookText, Cover, Icon, PhotoButton, plural, Progress, readingLabel, Sheet } from './parts';

interface Props {
  file: File;
  books: Book[];
  onAdd: (b: NewBook[]) => Promise<AddResult>;
  onClose: () => void;
  onRetry: (f: File) => void;
  onSearch: (q: string) => void;
}

export function CheckSheet({ file, books, onAdd, onClose, onRetry, onSearch }: Props) {
  const [result, setResult] = useState<CheckResult>();
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ label: string; fraction?: number }>({ label: 'Looking at your photo' });
  const adding = useRef(false);
  const [preview] = useState(() => URL.createObjectURL(file));

  useEffect(() => {
    const stop = new AbortController();
    (async () => {
      try {
        const photo = await loadPhoto(file, 1600);
        const r = await checkBook(photo, books, (stage, fraction) => setProgress({ label: readingLabel(stage), ...(stage !== 'looking' && { fraction }) }), stop.signal);
        if (!stop.signal.aborted) setResult(r);
      } catch (e) {
        if (!stop.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      stop.abort();
      URL.revokeObjectURL(preview);
    };
  }, []);

  const add = async (book: BookInfo, status: NewBook['status']) => {
    if (adding.current) return;
    adding.current = true;
    await onAdd([{ ...book, status }]);
    onClose();
  };

  return (
    <Sheet title="Check a book" onClose={onClose}>
      {!result && !error && (
        <>
          <img class="preview" src={preview} alt="Your photo" />
          <Progress {...progress} />
        </>
      )}
      {error && (
        <>
          <Verdict kind="unknown" title="The photo could not be read" detail={error} />
          <p class="hint">You can type the title instead.</p>
          <SearchText text="" onSearch={onSearch} />
        </>
      )}
      {result?.kind === 'match' && (
        <>
          {result.also ? (
            <Verdict
              kind="unknown"
              title={result.book.status === 'owned' ? `You own ${result.book.title}` : result.book.status === 'read' ? `You read ${result.book.title}, but do not own it` : `${result.book.title} is on your list`}
              detail={`But the cover also says “${result.also}”. If that is part of the title, this is another book.`}
            />
          ) : (
            <Verdict
              kind={result.book.status}
              title={result.book.status === 'owned' ? 'You own this' : result.book.status === 'read' ? 'You do not own this' : 'You do not own this yet'}
              detail={result.book.status === 'owned' ? 'It is already in your library.' : result.book.status === 'read' ? 'You have read it, but it is not marked as owned.' : 'It is on your want to read list.'}
            />
          )}
          <div class="book still"><Cover book={result.book} /><BookText book={result.book} /></div>
          {result.also && <SearchText text={[result.book.title, result.also].join(' ')} onSearch={onSearch} />}
          {result.book.status !== 'owned' && (
            <button class="primary wide" onClick={() => add(result.book, 'owned')}>{result.book.status === 'read' ? 'I own it' : 'I bought it'}</button>
          )}
        </>
      )}
      {result?.kind === 'maybe' && (
        <>
          <Verdict kind="unknown" title="Not sure about this one" detail={result.books.length > 1 ? 'These books in your library look similar, but the photo does not fully match. It may be another book in the series. Compare the titles.' : 'This book in your library looks similar, but the photo does not fully match. It may be another book in the series. Compare the titles.'} />
          <ul class="books">
            {result.books.map((b) => (
              <li key={b.id}>
                <div class="book still">
                  <Cover book={b} />
                  <BookText book={b} />
                  <Badge status={b.status} />
                </div>
              </li>
            ))}
          </ul>
          <p class="hint">None of these? Search for the words on the cover.</p>
          <SearchText text={result.text} onSearch={onSearch} />
        </>
      )}
      {result?.kind === 'absent' && (
        <>
          <Verdict kind="absent" title="Not in your library" detail="The photo looks like this book." />
          <div class="book still"><Cover book={result.book} /><BookText book={result.book} year /></div>
          <div class="row">
            <button class="secondary" onClick={() => add(result.book, 'wanted')}>Want to read</button>
            <button class="secondary" onClick={() => add(result.book, 'owned')}>I own it</button>
          </div>
          {result.byAuthor.length > 0 && (
            <section>
              <h3>You have {plural(result.byAuthor.length, 'book')} by this author</h3>
              <p class="hint">Look here if the book also goes by another title.</p>
              <ul class="books">
                {result.byAuthor.map((b) => (
                  <li key={b.id}>
                    <div class="book still"><Cover book={b} /><BookText book={b} /><Badge status={b.status} /></div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      {result?.kind === 'unknown' && (
        <>
          <Verdict
            kind="unknown"
            title="No clear match"
            detail={
              result.text
                ? `Nothing in your library matches the words in this photo for certain${result.offline ? ', and Open Library could not be reached' : ''}. Check the words below.`
                : 'There were no readable words or barcode in this photo. Hold the phone steady, with the cover or the barcode on the back in full view.'
            }
          />
          {result.text && <SearchText text={result.text} onSearch={onSearch} />}
        </>
      )}
      {(result || error) && (
        <PhotoButton use="check" class="secondary wide" camera onPhoto={onRetry}>
          <Icon name="camera" /> Check another book
        </PhotoButton>
      )}
    </Sheet>
  );
}

const Verdict = ({ kind, title, detail }: { kind: Status | 'absent' | 'unknown'; title: string; detail: string }) => (
  <div class={`verdict ${kind}`} role="status">
    {kind === 'owned' && <Icon name="check" />}
    <div>
      <strong>{title}</strong>
      <p>{detail}</p>
    </div>
  </div>
);

function SearchText({ text, onSearch }: { text: string; onSearch: (q: string) => void }) {
  const [value, setValue] = useState(text);
  return (
    <form
      class="row"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(value);
      }}
    >
      <label class="field grow">
        {text ? 'Words in the photo' : 'Title or author'}
        <input value={value} onInput={(e) => setValue(e.currentTarget.value)} />
      </label>
      <button class="primary">Search</button>
    </form>
  );
}
