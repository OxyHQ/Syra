import { readFileSync, writeFileSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HEAD_MARKER, ROOT_MARKER } from '../../packages/frontend/seo/document';
import { readWebRoutes } from '../../packages/frontend/scripts/web-routes';

import { checkWebBudget } from './budget.mjs';

const listener = resolve(import.meta.dir, '../listener');
const frontend = resolve(import.meta.dir, '../../packages/frontend');
const dist = join(listener, '.bloom/dist/web');
const html = join(dist, 'index.html');

// Fail the release if the route table and metadata diverge.
readWebRoutes();
const original = readFileSync(html, 'utf8');
const social = readFileSync(join(frontend, 'seo/social.html'), 'utf8')
  .match(/<meta (?:property="og:image|name="twitter:image)[^>]*>/g)
  ?.join('\n');
if (!social) throw new Error('Missing Syra social card');
const shell = original.includes(HEAD_MARKER)
  ? original
  : original
      .replace(/<link rel="canonical"[^>]*>/g, '')
      .replace(
        /<meta (?:property="og:(?:type|title|url|image)"|name="twitter:(?:title|card|image)")[^>]*>/g,
        '',
      )
      .replace('</head>', `${HEAD_MARKER}${social}</head>`)
      .replace(
        '<div id="root"></div>',
        `<div data-bloom-origin-frame>${ROOT_MARKER}</div><div id="root"></div>`,
      );
writeFileSync(html, shell);
for (const file of [
  '.well-known',
  'llms.txt',
  'sw.js',
  '_headers',
  'icons',
  'apple-touch-icon.png',
  'social-image.jpg',
  '_routes.json',
]) {
  cpSync(join(frontend, 'public', file), join(dist, file), { recursive: true });
}
cpSync(join(frontend, 'public/manifest.json'), join(dist, 'manifest.webmanifest'));
const seo = Bun.spawnSync(['bun', join(frontend, 'scripts/write-web-seo.mjs'), dist], {
  cwd: frontend,
  stdout: 'inherit',
  stderr: 'inherit',
});
if (!seo.success) process.exit(1);

const studio = resolve(import.meta.dir, '../studio/.bloom/dist/web');
for (const file of ['.well-known', '_redirects', '_routes.json', '_headers', 'sw.js']) {
  cpSync(resolve(import.meta.dir, '../../packages/studio/public', file), join(studio, file), {
    recursive: true,
  });
}
const studioPage = join(studio, 'index.html');
const source = readFileSync(studioPage, 'utf8');
if (!source.includes('name="robots"')) {
  writeFileSync(
    studioPage,
    source.replace('</head>', '<meta name="robots" content="noindex"></head>'),
  );
}

checkWebBudget('listener', dist);
checkWebBudget('studio', studio);
