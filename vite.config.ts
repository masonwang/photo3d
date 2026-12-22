import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: {
    alias: {
      // From the CDN at runtime, like build.mjs does. Keep the versions the same.
      '@huggingface/transformers':
        'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.2/dist/transformers.min.js',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
  },
});
