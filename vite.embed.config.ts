// Builds the Shadow Studio background embed as one self-contained ES module (three bundled in):
//   npx vite build --config vite.embed.config.ts   →  dist-embed/shadow-bg.js
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist-embed',
    emptyOutDir: true,
    lib: {
      entry: fileURLToPath(new URL('./src/embed/shadowBackground.ts', import.meta.url)),
      formats: ['es'],
      fileName: () => 'shadow-bg.js',
    },
  },
});
