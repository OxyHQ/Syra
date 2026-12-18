import { readdirSync, readFileSync, writeFileSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { HEAD_MARKER, ROOT_MARKER } from '../../packages/frontend/seo/document';
import { PAGES } from '../../packages/frontend/seo/pages';

import { checkWebBudget } from './budget.mjs';

const listener = resolve(import.meta.dir, '../listener');
const frontend = resolve(import.meta.dir, '../../packages/frontend');
const dist = join(listener, '.bloom/dist/web');
const html = join(dist, 'index.html');

// Keep one authority for public titles, links, the sitemap and 404s. The existing
// Pages worker can use Expo's routing table only while the file routes agree.
function routes(root, extension) {
  return readdirSync(root, { recursive: true })
    .filter(
      (file) =>
        file.endsWith(extension) && !file.endsWith(`_layout${extension}`) && file !== '+html.tsx',
    )
    .map((file) => `/${file.slice(0, -extension.length)}`.replace(/\/index$/, '') || '/')
    .sort();
}
for (const [name, app] of [
  ['listener', 'frontend'],
  ['studio', 'studio'],
]) {
  const bloom = routes(resolve(import.meta.dir, '..', name, 'app'), '.bloom');
  const expo = routes(resolve(import.meta.dir, '../../packages', app, 'app'), '.tsx');
  if (JSON.stringify(bloom) !== JSON.stringify(expo)) throw new Error(`Route mismatch: ${name}`);
  if (name === 'listener' && bloom.some((path) => path !== '/+not-found' && !PAGES[path])) {
    throw new Error('Missing SEO metadata for a listener route');
  }
}
const original = readFileSync(html, 'utf8');
const social = readFileSync(join(frontend, 'public/index.html'), 'utf8')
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
for (const file of ['.well-known', '_redirects', '_routes.json']) {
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
