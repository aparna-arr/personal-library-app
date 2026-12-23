/** True in the copy that is packed inside the Android app. */
export const IN_APK = import.meta.env.MODE === 'android';

interface AndroidApp {
  saveCsv(name: string, text: string): void;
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
