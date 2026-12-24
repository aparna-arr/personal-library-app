import { useEffect } from 'preact/hooks';
import { toCsv } from './lib/importers';
import type { Book } from './lib/types';

/** True in the copy that is packed inside the Android app. */
export const IN_APK = import.meta.env.MODE === 'android';

interface AndroidApp {
  saveCsv(name: string, text: string): void;
  /** Writes a backup without asking, and removes old ones. Says whether it worked. */
  autoBackup(text: string): boolean;
  /** When the newest automatic backup was made, in milliseconds, or 0. */
  lastBackup(): number;
  /** The address of a photo that was taken while Android had closed the page, or an empty text. Each photo is given once. */
  lostPhoto(): string;
  version(): string;
}

declare global {
  interface Window {
    /** Added by MainActivity.kt. */
    AndroidApp?: AndroidApp;
    /** Called by the Android back button. Returns false when there is nothing to go back from. */
    goBack?: () => boolean;
    /** Called by the app when a photo arrives that no page is waiting for. */
    photoArrived?: () => void;
  }
}

/** What a photo is for. Kept in storage, because Android may restart the page while the camera is open. */
export type PhotoUse = 'check' | 'shelf';
const PHOTO_USE = 'photo-for';
export const rememberPhotoUse = (use: PhotoUse) => localStorage.setItem(PHOTO_USE, use);

/** The photo that was being taken when Android closed the page, if there is one. */
export async function lostPhoto(): Promise<{ file: File; use: PhotoUse } | undefined> {
  const address = window.AndroidApp?.lostPhoto();
  if (!address) return undefined;
  const blob = await (await fetch(address)).blob();
  return { file: new File([blob], address.split('/').pop()!, { type: 'image/jpeg' }), use: localStorage.getItem(PHOTO_USE) === 'shelf' ? 'shelf' : 'check' };
}

export function saveCsv(name: string, text: string) {
  if (window.AndroidApp) return window.AndroidApp.saveCsv(name, text);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** What an import of this file would bring back. */
export const backupText = (books: Book[]) => '\uFEFF' + toCsv(books);

const BACKED_UP = 'backed-up';
const BACKUP_FAILED = 'backup-failed';
export const backupFailed = () => localStorage.getItem(BACKUP_FAILED) !== null;

function fingerprint(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}:${hash}`;
}

/** Saves a copy when the library changed since the last one. An empty library never replaces a backup. */
function backUp(books: Book[]) {
  const app = window.AndroidApp;
  if (!app?.autoBackup || !books.length) return;
  const text = backupText(books);
  const mark = fingerprint(text);
  if (localStorage.getItem(BACKED_UP) === mark && app.lastBackup() > 0) return;
  if (app.autoBackup(text)) {
    localStorage.setItem(BACKED_UP, mark);
    localStorage.removeItem(BACKUP_FAILED);
  } else {
    localStorage.setItem(BACKUP_FAILED, '1');
  }
}

/** Backs up a little after the last change, or as soon as the person leaves the app. */
export function useBackup(books: Book[] | undefined) {
  useEffect(() => {
    if (!books) return;
    const timer = setTimeout(() => backUp(books), 10_000);
    const leave = () => document.visibilityState === 'hidden' && backUp(books);
    document.addEventListener('visibilitychange', leave);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', leave);
    };
  }, [books]);
}
