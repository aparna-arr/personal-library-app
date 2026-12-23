import { useEffect, useState } from 'preact/hooks';
import type { Book } from '../lib/types';
import { Cover, Sheet, StatusPicker } from './parts';

export function BookSheet({ book, onSave, onRemove, onClose, guard }: { guard: { current: (() => boolean) | undefined }; book: Book; onSave: (b: Book) => Promise<void>; onRemove: (b: Book) => void; onClose: () => void }) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const changed = title.trim() !== book.title || author.trim() !== book.author;
  const [asking, setAsking] = useState(false);
  /** Says whether the back button was used up by the question about unsaved changes. */
  const hold = () => {
    if (!changed || asking) return false;
    setAsking(true);
    return true;
  };
  useEffect(() => {
    guard.current = hold;
    return () => {
      guard.current = undefined;
    };
  });
  return (
    <Sheet title="Book details" onClose={() => hold() || onClose()}>
      {asking && (
        <div class="verdict unknown" role="alert">
          <div>
            <p>You changed this book but did not save it.</p>
            <div class="row">
              <button class="secondary" onClick={onClose}>Discard changes</button>
              <button class="primary" onClick={() => setAsking(false)}>Keep editing</button>
            </div>
          </div>
        </div>
      )}
      <div class="detail">
        <Cover book={book} large />
        <div>
          <StatusPicker value={book.status} onChange={(status) => onSave({ ...book, status })} />
          {book.year && <p>{book.calibre ? 'Published' : 'First published'} in {book.year}</p>}
          {book.isbn && <p>ISBN {book.isbn}</p>}
          {book.also && <p>With {book.also}</p>}
          <p>Added {new Date(book.addedAt).toLocaleDateString(undefined, { dateStyle: 'medium', ...(book.addedAt.endsWith('T00:00:00.000Z') && { timeZone: 'UTC' }) })}</p>
        </div>
      </div>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave({ ...book, title: title.trim(), author: author.trim() });
          onClose();
        }}
      >
        <label class="field">
          Title
          <textarea class="one" rows={1} required value={title} onInput={(e) => setTitle(e.currentTarget.value.replace(/\n/g, ' '))} />
        </label>
        <label class="field">
          Author
          <input value={author} onInput={(e) => setAuthor(e.currentTarget.value)} />
        </label>
        <div class="row">
          <button type="button" class="danger" onClick={() => onRemove(book)}>Remove book</button>
          <button class="primary" disabled={!changed || !title.trim()}>Save changes</button>
        </div>
      </form>
    </Sheet>
  );
}
