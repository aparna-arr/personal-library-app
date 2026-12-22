import { useState } from 'preact/hooks';
import { toCsv } from '../lib/importers';
import type { Book } from '../lib/types';
import { prepareReader } from '../ocr/client';
import { plural, Progress, readingLabel, Sheet } from './parts';

export function SettingsSheet({ books, onClose }: { books: Book[]; onClose: () => void }) {
  const [reader, setReader] = useState<number | 'ready' | 'failed'>();
  const download = () => {
    const url = URL.createObjectURL(new Blob(['\uFEFF' + toCsv(books)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `my-library-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const prepare = async () => {
    setReader(0);
    try {
      await prepareReader((_, f) => setReader(f));
      setReader('ready');
    } catch {
      setReader('failed');
    }
  };
  return (
    <Sheet title="Backup and settings" onClose={onClose}>
      <section class="setting">
        <h3>Back up your library</h3>
        <p>
          Your library is saved only in this browser on this device. Save a copy now and then. To restore it, or to move it to another device, import the file there.
        </p>
        <button class="primary" disabled={!books.length} onClick={download}>Save {plural(books.length, 'book')} as CSV</button>
      </section>
      <section class="setting">
        <h3>Get photos ready for the shop</h3>
        <p>Reading photos needs a one-time download of about 45 MB. Get it now on Wi-Fi, and it works later without a signal.</p>
        {typeof reader === 'number' ? (
          <Progress label={readingLabel('loading')} fraction={reader} />
        ) : reader === 'ready' ? (
          <p class="good" role="status">Ready. Photos can be read without a connection.</p>
        ) : (
          <button class="secondary" onClick={prepare}>Download the text reader</button>
        )}
        {reader === 'failed' && <p class="error" role="alert">The download did not finish. Check your connection and try again.</p>}
      </section>
      <section class="setting">
        <h3>Your privacy</h3>
        <p>
          Photos are read on this device and never uploaded. To look up new books and covers, the app sends the title, author or ISBN to <a href="https://openlibrary.org" target="_blank" rel="noreferrer">Open Library</a>.
        </p>
      </section>
    </Sheet>
  );
}
