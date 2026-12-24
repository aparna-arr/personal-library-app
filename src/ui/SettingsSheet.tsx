import { useState } from 'preact/hooks';
import type { Book } from '../lib/types';
import { prepareReader } from '../ocr/client';
import { backupFailed, backupText, IN_APK, saveCsv } from '../platform';
import { plural, Progress, readingLabel, Sheet } from './parts';

export function SettingsSheet({ books, onRemoveAll, onClose }: { books: Book[]; onRemoveAll: () => void; onClose: () => void }) {
  const [reader, setReader] = useState<number | 'ready' | 'failed'>();
  const [sure, setSure] = useState(false);
  const download = () => saveCsv(`my-library-${new Date().toISOString().slice(0, 10)}.csv`, backupText(books));
  const prepare = async () => {
    setReader(0);
    try {
      await prepareReader((_, f) => setReader(f));
      setReader('ready');
    } catch {
      setReader('failed');
    }
  };
  const last = window.AndroidApp?.lastBackup?.() ?? 0;
  return (
    <Sheet title="Backup and settings" onClose={onClose}>
      <section class="setting">
        <h3>Back up your library</h3>
        <p>
          Your library is saved only {IN_APK ? 'in this app on this phone' : 'in this browser on this device'}. Save a copy now and then. To restore it, or to move it to another device, import the file there. It is a CSV file, which Excel can open too.
        </p>
        {IN_APK && (
          <>
            <p>
              The app also saves a copy by itself after you make changes, in the Download folder under My Library. It keeps three at most: the newest, and up to two that are about a week apart. They stay there if you remove the app. If you lose the phone they are lost too, so save a copy somewhere else as well.
            </p>
            <p class={backupFailed() ? 'error' : 'good'} role="status">
              {backupFailed() ? 'The last automatic backup could not be saved. The phone may be full. The app will try again.' : last ? `Last automatic backup: ${new Date(last).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'No automatic backup yet.'}
            </p>
          </>
        )}
        <button class="primary" disabled={!books.length} onClick={download}>Save a backup of {plural(books.length, 'book')}</button>
      </section>
      {!IN_APK && (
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
      )}
      <section class="setting">
        <h3>Your privacy</h3>
        <p>
          Photos are read on this device and never uploaded. To look up new books and covers, the app sends the title, author or ISBN to <a href="https://openlibrary.org" target="_blank" rel="noreferrer">Open Library</a>.
        </p>
      </section>
      {window.AndroidApp?.version && <p class="hint">Version {window.AndroidApp.version()}</p>}
      {books.length > 0 && (
        <section class="setting">
          <h3>Start again</h3>
          <p>Remove every book from this app, for example after an import that went wrong. Save a copy first if you may want them back.</p>
          {sure ? (
            <div class="row">
              <button class="secondary" onClick={() => setSure(false)}>Keep my books</button>
              <button class="danger" onClick={onRemoveAll}>Yes, remove {plural(books.length, 'book')}</button>
            </div>
          ) : (
            <button class="secondary" onClick={() => setSure(true)}>Remove all books</button>
          )}
        </section>
      )}
    </Sheet>
  );
}
