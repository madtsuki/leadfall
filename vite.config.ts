import { defineConfig } from 'vite';

/** Where the game will live, such as https://example.com/leadfall/. Link previews need the full address of their picture. */
const site = process.env.SITE_URL?.replace(/\/*$/, '/');

export default defineConfig({
  // Relative paths, so the build works at the top of a site, in a folder, or inside a game portal's frame.
  base: './',
  // No hot reload: saving a file would throw away the match being played. Refresh to pick up changes.
  server: { hmr: false },
  // three.js is most of it, and rarely changes: on its own, returning players keep it between updates.
  build: {
    chunkSizeWarningLimit: 800,
    rolldownOptions: { output: { codeSplitting: { groups: [{ name: 'three', test: /node_modules/ }] } } },
  },
  plugins: [
    {
      name: 'link-preview',
      transformIndexHtml: () =>
        site
          ? [
              { tag: 'meta', attrs: { property: 'og:url', content: site }, injectTo: 'head' },
              { tag: 'meta', attrs: { property: 'og:image', content: `${site}cover.jpg` }, injectTo: 'head' },
              {
                tag: 'meta',
                attrs: { name: 'twitter:card', content: 'summary_large_image' },
                injectTo: 'head',
              },
              { tag: 'link', attrs: { rel: 'canonical', href: site }, injectTo: 'head' },
            ]
          : [],
    },
  ],
});
