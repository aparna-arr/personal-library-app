import '@fontsource-variable/bricolage-grotesque';
import './style.css';
import { render } from 'preact';
import { registerSW } from 'virtual:pwa-register';
import { LibraryStore } from './lib/store';
import { IN_APK } from './platform';
import { App } from './ui/App';

if (!IN_APK) registerSW({ immediate: true });

const root = document.getElementById('app')!;
LibraryStore.open().then(
  (store) => render(<App store={store} />, root),
  () => render(<p class="fatal">Your browser is not letting this app save data. Leave private browsing and open it again.</p>, root),
);
