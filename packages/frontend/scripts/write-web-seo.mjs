/**
 * Adds to the web export what a single-page app does not give crawlers:
 * `_worker.js` (per-route HTML and real 404s, see `seo/worker.ts`),
 * `sitemap.xml` and `robots.txt`. `llms.txt` is a plain file in `public/`.
 *
 * Runs last in the build: `_worker.js` runs on Cloudflare and is never served
 * to a browser, so the bundle inventory and budget do not count it.
 *
 * Usage: bun ./scripts/write-web-seo.mjs dist
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HomeLanding } from '../seo/HomeLanding';
import { HEAD_MARKER, renderSitemap, ROOT_MARKER } from '../seo/document';
import { renderRobots } from '../seo/robots';
import webRoutes from './web-routes.js';

const frontend = resolve(import.meta.dirname, '..');
const dist = resolve(process.argv[2] ?? 'dist');

function fail(message) {
  console.error(`write-web-seo: ${message}`);
  process.exit(1);
}

const shell = readFileSync(join(dist, 'index.html'), 'utf8');
for (const marker of [HEAD_MARKER, ROOT_MARKER]) {
  if (!shell.includes(marker)) fail(`index.html lost the ${marker} marker of public/index.html`);
}
// The worker tells a missing file from a real one by Pages' HTML fallback.
const otherPages = readdirSync(dist, { recursive: true })
  .map(String)
  .filter((file) => file.endsWith('.html') && file !== 'index.html' && !file.endsWith('404.html'));
if (otherPages.length > 0) fail(`the worker would answer 404 for ${otherPages.join(', ')}`);

const result = await globalThis.Bun.build({
  entrypoints: [join(frontend, 'seo/worker-entry.ts')],
  target: 'browser',
  format: 'esm',
  define: {
    SYRA_WEB_ROUTES: JSON.stringify(webRoutes.readWebRoutes(join(frontend, 'app'))),
    SYRA_HOME_HTML: JSON.stringify(renderToStaticMarkup(createElement(HomeLanding))),
  },
});
if (!result.success) fail(result.logs.join('\n'));
writeFileSync(join(dist, '_worker.js'), await result.outputs[0].text());
writeFileSync(join(dist, 'sitemap.xml'), renderSitemap());
writeFileSync(join(dist, 'robots.txt'), renderRobots());
console.log('write-web-seo: wrote _worker.js, sitemap.xml and robots.txt');
