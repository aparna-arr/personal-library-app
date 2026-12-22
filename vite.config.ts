import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// `android` mode builds the copy that is packed inside the APK.
export default defineConfig(({ mode }) => ({
  build: { outDir: mode === 'android' ? 'dist-android' : 'dist', emptyOutDir: true, cssTarget: 'chrome111' },
  // Relative, so the app works at any address, such as a GitHub Pages subfolder.
  base: './',
  worker: { format: 'es' },
  plugins: [
    preact(),
    VitePWA({
      // The APK already holds every file, so it needs no offline copy.
      disable: mode === 'android',
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg', 'icon-192.png'],
      manifest: {
        name: 'My Library',
        short_name: 'My Library',
        description: 'Check whether you already own a book.',
        display: 'standalone',
        start_url: './',
        scope: './',
        background_color: '#f2f4f0',
        theme_color: '#0f5a43',
        icons: [
          { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,woff2,svg}'],
        // The text reader is large, so it is saved on first use instead of at install.
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) => sameOrigin && /\.(onnx|wasm)$|\/ocr\/chars\.txt$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'text-reader-v1' },
          },
          {
            urlPattern: ({ url }) => url.hostname === 'covers.openlibrary.org',
            handler: 'CacheFirst',
            options: { cacheName: 'covers', expiration: { maxEntries: 600 }, cacheableResponse: { statuses: [0, 200] } },
          },
        ],
      },
    }),
  ],
}));
