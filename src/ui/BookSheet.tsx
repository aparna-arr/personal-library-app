import { useState } from 'preact/hooks';
import type { Book } from '../lib/types';
import { Cover, Sheet, StatusPicker } from './parts';

export function BookSheet({ book, onSave, onRemove, onClose }: { book: Book; onSave: (b: Book) => Promise<void>; onRemove: (b: Book) => void; onClose: () => void }) {
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const changed = title.trim() !== book.title || author.trim() !== book.author;
  return (
    <Sheet title="Book details" onClose={onClose}>
      <div class="detail">
        <Cover book={book} large />
        <div>
          <StatusPicker value={book.status} onChange={(status) => onSave({ ...book, status })} />
          {book.year && <p>{book.calibre ? 'Published' : 'First published'} in {book.year}</p>}
          {book.isbn && <p>ISBN {book.isbn}</p>}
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
          <input required value={title} onInput={(e) => setTitle(e.currentTarget.value)} />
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
