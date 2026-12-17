import { defineConfig } from 'vite';
import brainPlugin from './server/brainPlugin.js';
import townExportPlugin from './server/townExportPlugin.js';

// Relative base so the build works on any GitHub Pages path (user.github.io/<repo>/).
// brainPlugin adds the local-only /api/brain/* middleware to `vite` and `vite preview` (never to the build).
export default defineConfig({
  base: './',
  plugins: [brainPlugin(), townExportPlugin()],
  build: { target: 'es2022', chunkSizeWarningLimit: 1200, assetsInlineLimit: 0 },
  server: { port: 5173, host: '127.0.0.1' },
});
