import { defineConfig } from 'vite';

/** Tools that run the game without a screen, as plain files for Node. */
export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: 'build/tools',
    emptyOutDir: true,
    target: 'node22',
    rolldownOptions: {
      input: { simulate: 'scripts/simulate.ts' },
      output: { entryFileNames: '[name].js' },
    },
  },
});
