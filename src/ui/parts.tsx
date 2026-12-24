import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { coverUrl } from '../lib/openlibrary';
import { IN_APK, rememberPhotoUse, type PhotoUse } from '../platform';
import type { BookInfo, Status } from '../lib/types';

const PATHS = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16.2 16.2 21 21',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4ZM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z',
  plus: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M5 12.5 10 17.5 19.5 7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  shelf: 'M4 20h16M6 20V6h3v14M11 20V4h3v16M16.5 20 14.6 7.3l2.9-.4L19.5 20',
  file: 'M7 3h7l4 4v14H7ZM14 3v4h4',
  list: 'M8 7h12M8 12h12M8 17h12M4 7h.01M4 12h.01M4 17h.01',
  back: 'M15 5l-7 7 7 7',
  next: 'M9 5l7 7-7 7',
};

export const Icon = ({ name }: { name: keyof typeof PATHS }) => (
  <svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

const CLOTH = ['#7c2d35', '#1f4f7a', '#2c5e3f', '#8a5a14', '#4b3a78', '#1d5f66', '#8c3f1f', '#3d4654'];

export function Cover({ book, large }: { book: BookInfo; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  let hash = 0;
  for (const c of book.title) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return (
    <span class={`cover${large ? ' large' : ''}`} style={{ background: CLOTH[hash % CLOTH.length] }} aria-hidden="true">
      <span>{[...book.title.replace(/^(the|an?)\s+/i, '')][0]?.toUpperCase()}</span>
      {book.coverId && !failed && (
        <img src={coverUrl(book.coverId, large ? 'M' : 'S')} alt="" loading="lazy" onError={() => setFailed(true)} />
      )}
    </span>
  );
}

export const BookText = ({ book, year }: { book: BookInfo; year?: boolean }) => (
  <span class="book-text">
    <span class="title">{book.title}</span>
    <span class="author">
      {book.author || 'Author not given'}
      {year && book.year ? `, ${book.year}` : ''}
    </span>
  </span>
);

/** A panel that slides over the page. Closes with the back button, Escape, or a tap outside. */
export function Sheet({ title, onClose, onBack, question, children }: { title: string; onClose: () => void; onBack?: () => void; question?: ComponentChildren; children: ComponentChildren }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [opener] = useState(() => document.activeElement);
  useEffect(() => {
    const dialog = ref.current!;
    if (!dialog.open) dialog.showModal();
    return () => {
      dialog.close();
      // Go back to where the person was, but do not open the keyboard for it.
      if (opener instanceof HTMLElement && !opener.matches('input[type=search], body')) setTimeout(() => !document.querySelector('dialog[open]') && opener.focus({ preventScroll: true }));
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div class="sheet">
        <header>
          {onBack && (
            <button class="round" onClick={onBack} aria-label="Back">
              <Icon name="back" />
            </button>
          )}
          <h2>{title}</h2>
          <button class="round" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </header>
        {question && <div class="question">{question}</div>}
        <div class="sheet-body">{children}</div>
      </div>
    </dialog>
  );
}

export function StatusPicker({ value, onChange }: { value: Status; onChange: (s: Status) => void }) {
  return (
    <div class="segments" role="group" aria-label="Status">
      <button aria-pressed={value === 'owned'} onClick={() => onChange('owned')}>I own it</button>
      <button aria-pressed={value === 'wanted'} onClick={() => onChange('wanted')}>Want to read</button>
      <button aria-pressed={value === 'read'} onClick={() => onChange('read')}>Read, not owned</button>
    </div>
  );
}

/** A button that opens the camera or the photo library. */
export function PhotoButton({ onPhoto, use, camera, class: cls, children }: { onPhoto: (f: File) => void; use: PhotoUse; camera?: boolean; class: string; children: ComponentChildren }) {
  return (
    <label class={cls}>
      {children}
      <input
        type="file"
        accept="image/*"
        {...(camera ? { capture: 'environment' as const } : {})}
        onClick={() => rememberPhotoUse(use)}
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (file) onPhoto(file);
        }}
      />
    </label>
  );
}

export function Progress({ label, fraction }: { label: string; fraction?: number }) {
  return (
    <div class="progress" role="status">
      <p>{label}</p>
      <progress {...(fraction === undefined ? {} : { value: fraction })} max={1} />
    </div>
  );
}

/** Asks before unfinished work is lost. */
export const Leaving = ({ text, leave, stay, onLeave, onStay }: { text: string; leave: string; stay: string; onLeave: () => void; onStay: () => void }) => (
  <div class="verdict unknown" role="alert">
    <div>
      <p>{text}</p>
      <div class="row">
        <button class="secondary" onClick={onLeave}>{leave}</button>
        <button class="primary" onClick={onStay}>{stay}</button>
      </div>
    </div>
  </div>
);

export const plural = (n: number, one: string, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const readingLabel = (stage: 'loading' | 'reading' | 'looking') =>
  stage === 'looking' ? 'Looking for this book' : stage === 'loading' ? (IN_APK ? 'Starting the text reader' : 'Getting the text reader. This happens once and takes about 45 MB.') : 'Reading the words in your photo';

export function LoadMore({ onVisible }: { onVisible: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const observer = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && onVisible(), { rootMargin: '800px' });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  });
  return <div ref={ref} class="load-more" />;
}
