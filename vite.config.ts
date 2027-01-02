/// <reference types="vitest/config" />
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { defineConfig } from 'vite';

/** Where the game will live, such as https://example.com/leadfall/. Link previews need the full address of their picture. */
const site = process.env.SITE_URL?.replace(/\/*$/, '/');

/** Names this version in Sentry. The server has to be given the same one. */
const release = process.env.SENTRY_RELEASE || process.env.RAILWAY_GIT_COMMIT_SHA || '';
/** Lets Sentry show our own code in crashes instead of the packed one. All three are needed to upload it. */
const { SENTRY_AUTH_TOKEN: authToken, SENTRY_ORG: org, SENTRY_PROJECT: project } = process.env;
const upload = !!(authToken && org && project);

export default defineConfig({
  define: { 'import.meta.env.VITE_RELEASE': JSON.stringify(release) },
  // Relative paths, so the build works at the top of a site, in a folder, or inside a game portal's frame.
  base: './',
  // No hot reload: saving a file would throw away the match being played. Refresh to pick up changes.
  server: { hmr: false },
  // Worktrees hold whole copies of the project, tests included. The first two are what vitest skips by itself.
  test: { exclude: ['**/node_modules/**', '**/.git/**', '.claude/**'] },
  // three.js is most of it, and rarely changes: on its own, returning players keep it between updates.
  build: {
    // Made only to be uploaded: nothing in the page mentions them, and they are deleted afterwards.
    sourcemap: upload && 'hidden',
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
    upload &&
      sentryVitePlugin({
        authToken,
        org,
        project,
        telemetry: false,
        release: { name: release || undefined, inject: false },
        sourcemaps: { filesToDeleteAfterUpload: 'dist/**/*.map' },
      }),
  ],
});
