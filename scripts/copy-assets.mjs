// Copies non-TS assets (SQL migrations, vendored htmx) next to the compiled output.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('dist/db/migrations', { recursive: true });
cpSync('src/db/migrations', 'dist/db/migrations', { recursive: true });
mkdirSync('public/vendor', { recursive: true });
cpSync('node_modules/htmx.org/dist/htmx.min.js', 'public/vendor/htmx.min.js');
