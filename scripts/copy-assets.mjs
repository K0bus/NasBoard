// Copies non-TS assets (SQL migrations, vendored htmx, self-hosted fonts) next to the compiled output.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/db/migrations', { recursive: true });
cpSync('src/db/migrations', 'dist/db/migrations', { recursive: true });
mkdirSync('public/vendor/fonts', { recursive: true });
cpSync('node_modules/htmx.org/dist/htmx.min.js', 'public/vendor/htmx.min.js');
// Latin subset covers French; fonts are self-hosted because the CSP only allows 'self'.
cpSync(
  'node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2',
  'public/vendor/fonts/inter.woff2',
);
cpSync(
  'node_modules/@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2',
  'public/vendor/fonts/outfit.woff2',
);
