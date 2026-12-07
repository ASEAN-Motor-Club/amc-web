import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { paraglideVitePlugin } from '@inlang/paraglide-js';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv, type UserConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { analyzer } from 'vite-bundle-analyzer';
import envCi from 'env-ci';
import { dotnetWasmAssetPlugin } from './vite-plugins/dotnet-wasm-asset.ts';
import path from 'node:path';
import fs from 'node:fs';
import { siteOrigin } from './src/lib/data/site.ts';

/**
 * The trees the dev server watches, relative to the project root. Chokidar stats every file it
 * watches, and on Windows that crawl was most of a cold start, so watch an allowlist instead of
 * the whole root (Vite has no `include` for it; `ignored` takes a predicate).
 * - `messages`, `project.inlang`: Paraglide registers them as watch files.
 * - `.svelte-kit/generated`: Kit rewrites it on route changes and HMR follows.
 * - `wasm/pakop/bin/Release`: the `pakop` package resolves into it.
 * Top-level files (vite.config.ts, .env*, tsconfig.json) stay watched so editing them restarts
 * the server. `static/` is not watched: Kit's dev server serves it straight from disk.
 */
const watchedTrees = [
  'src',
  'messages',
  'project.inlang',
  '.svelte-kit/generated',
  'wasm/pakop/bin/Release',
];

function isUnwatched(root: string, file: string, stats?: fs.Stats): boolean {
  const rel = path.relative(root, file).replaceAll('\\', '/');
  // The root itself, and files Vite adds from outside it (linked packages), stay watched.
  if (rel === '' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
  if (watchedTrees.some((tree) => rel === tree || rel.startsWith(`${tree}/`))) return false;
  // Ancestors of a watched tree must be walked to reach it.
  if (watchedTrees.some((tree) => tree.startsWith(`${rel}/`))) return false;
  if (!rel.includes('/')) {
    // Chokidar asks once without stats; top-level entries are few, so stat them.
    const isDir = stats
      ? stats.isDirectory()
      : fs.statSync(file, { throwIfNoEntry: false })?.isDirectory();
    return isDir ?? false;
  }
  return true;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  const { isCi } = envCi();

  return {
    plugins: [
      dotnetWasmAssetPlugin(),
      tailwindcss(),
      sveltekit({
        preprocess: vitePreprocess(),
        adapter: adapter({ fallback: 'fallback.html' }),
        // Prerendered `event.url` / `page.url` carry the real origin, so canonical and og:url are absolute.
        paths: { origin: siteOrigin },
        prerender: {
          // /releases/ is a static tree nginx serves from /var/lib/mod-releases, not a route in
          // this app. The crawler still follows same-origin links to the mod paks and mod docs
          // from /mods, so those 404s are expected rather than broken links.
          handleHttpError: ({ path, message }) => {
            if (path === '/releases' || path.startsWith('/releases/')) return;
            throw new Error(message);
          },
        },
      }),
      paraglideVitePlugin({
        emitTsDeclarations: true,
        project: './project.inlang',
        outdir: './src/lib/paraglide',
        strategy: ['custom-svelteReactiveLocale', 'baseLocale'],
        localStorageKey: 'siteLocale',
      }),
      // Kit 3 builds client and ssr as environments of one Vite build and leaves the top-level
      // `build.outDir` at Vite's default (`dist`), which is where the analyzer would write. The
      // client output is what adapter-static copies into `build/`, so the report ends up at
      // `build/stats.html`. Assign rather than spread: the analyzer swaps its own hooks after creation.
      Object.assign(
        analyzer({
          enabled: !isCi,
          analyzerMode: 'static',
          fileName: path.resolve('.svelte-kit/output/client/stats.html'),
          exclude: /.+\.(mp4|avif|png|jpg|jpeg|gif|svg)$/,
        }),
        { applyToEnvironment: (environment: { name: string }) => environment.name === 'client' },
      ),
    ],
    build: {},
    // Monaco's worker bootstrap expects module workers; Vite still defaults to 'iife'.
    worker: {
      format: 'es',
    },
    // Monaco ships ~1000 modules and 101 stylesheets; prebundling it fights the lazy chunk.
    optimizeDeps: {
      exclude: ['monaco-editor'],
    },
    server: {
      watch: {
        ignored: (file: string, stats?: fs.Stats) => isUnwatched(process.cwd(), file, stats),
      },
      fs: {
        allow: ['wasm'],
      },
      proxy: {
        '/icecast-status': {
          target: env.VITE_ICE_CAST,
          changeOrigin: true,
          secure: true,
          rewrite: (path: string) => path.replace(/^\/icecast-status/, '/status-json.xsl'),
        },
        '/login/token': {
          target: env.VITE_API_BASE,
          secure: true,
          rewrite: (path: string) => path.replace(/^\/login/, '/api/login'),
        },
      },
    },
  } as UserConfig;
});
