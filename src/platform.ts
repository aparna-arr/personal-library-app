/** True in the copy that is packed inside the Android app. */
export const IN_APK = import.meta.env.MODE === 'android';

interface AndroidApp {
  saveCsv(name: string, text: string): void;
}

declare global {
  interface Window {
    /** Added by MainActivity.kt. */
    AndroidApp?: AndroidApp;
    /** Called by the Android back button. Returns false when there is nothing to go back from. */
    goBack?: () => boolean;
  }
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
