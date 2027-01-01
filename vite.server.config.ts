import { defineConfig } from 'vite';

/** The match server, as plain files for Node. */
export default defineConfig({
  publicDir: false,
  build: {
    ssr: true,
    outDir: 'build',
    emptyOutDir: true,
    target: 'node22',
    rolldownOptions: {
      input: { index: 'server/index.ts', mapper: 'server/mapper.ts', pitThread: 'server/pitThread.ts' },
      output: { entryFileNames: '[name].js' },
    },
  },
});
