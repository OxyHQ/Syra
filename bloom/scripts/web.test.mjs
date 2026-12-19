import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { HOME_HEADING } from '../../packages/frontend/seo/home';
import { PAGES } from '../../packages/frontend/seo/pages';

const dist = resolve(import.meta.dir, '../listener/.bloom/dist/web');
const worker = (await import(resolve(dist, '_worker.js'))).default;
const shell = await Bun.file(resolve(dist, 'index.html')).text();
const env = {
  ASSETS: { fetch: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }) },
};
async function visit(path) {
  const response = await worker.fetch(new Request(new URL(path, 'https://syra.fm')), env);
  return { status: response.status, html: await response.text() };
}

test('home exposes one canonical address and the same text before hydration', async () => {
  const { status, html } = await visit('/?from=web');
  expect(status).toBe(200);
  expect(html).toContain(HOME_HEADING);
  expect(html).toContain('data-bloom-origin-frame');
  expect(html.match(/rel="canonical"/g)).toHaveLength(1);
  expect(html).toContain('href="https://syra.fm/"');
  expect(html).toContain('application/ld+json');
  expect(html.match(/property="og:image"/g)).toHaveLength(1);
});
test('shared deep links exclude playback time from canonical metadata', async () => {
  const { status, html } = await visit('/track/example?t=70');
  expect(status).toBe(200);
  expect(html).toContain('href="https://syra.fm/track/example"');
  expect(html).not.toContain('?t=70');
});
test('private routes stay out of search and missing pages return 404', async () => {
  const library = await visit('/library');
  expect(library.status).toBe(200);
  expect(library.html).toContain(PAGES['/library'].title);
  expect(library.html).toContain('noindex');
  const missing = await visit('/does-not-exist');
  expect(missing.status).toBe(404);
  expect(missing.html).toContain('noindex');
});

test('both sites ship Android app links and Studio starts private', async () => {
  for (const [app, id] of [
    ['listener', 'fm.syra.app'],
    ['studio', 'fm.syra.studio'],
  ]) {
    const web = resolve(import.meta.dir, '..', app, '.bloom/dist/web');
    const links = await Bun.file(resolve(web, '.well-known/assetlinks.json')).json();
    expect(links.some((link) => link.target.package_name === id)).toBe(true);
    if (app === 'studio')
      expect(await Bun.file(resolve(web, 'index.html')).text()).toContain(
        'name="robots" content="noindex"',
      );
  }
});

for (const name of ['listener', 'studio']) {
  test(`${name} refreshes cached startup assets when their contents change`, async () => {
    const web = resolve(import.meta.dir, '..', name, '.bloom/dist/web');
    const html =
      name === 'listener'
        ? (await visit('/search?q=test')).html
        : await Bun.file(resolve(web, 'index.html')).text();
    for (const file of ['entry.js', 'bloom.css']) {
      const bytes = await Bun.file(resolve(web, file)).arrayBuffer();
      const hash = new Bun.CryptoHasher('sha256').update(bytes).digest('hex').slice(0, 16);
      expect(html).toContain(`"/${file}?v=${hash}"`);
      expect(html).not.toContain(`"/${file}"`);
    }
  });
  test(`${name} ships standalone Bloom with production endpoints and retires the old worker`, async () => {
    const dir = resolve(import.meta.dir, '..', name);
    const web = resolve(dir, '.bloom/dist/web');
    const { config } = await Bun.file(resolve(dir, 'bloom.json')).json();
    const chunks = [];
    for await (const file of new Bun.Glob('*.js').scan(web)) {
      if (!file.startsWith('_') && file !== 'sw.js')
        chunks.push(await Bun.file(resolve(web, file)).text());
    }
    const source = chunks.join('\n');
    expect(source.includes(config.clientId.release)).toBe(true);
    expect(source.includes(config.api.release)).toBe(true);
    expect(source.includes(config.clientId.debug)).toBe(false);
    expect(
      /react-dom\/client|react\.production\.min|react\.transitional\.element|expo-router|__REACT_DEVTOOLS_GLOBAL_HOOK__|@expo\//.test(
        source,
      ),
    ).toBe(false);
    const sw = await Bun.file(resolve(web, 'sw.js')).text();
    expect(sw).toContain('registration.unregister()');
    expect(sw).not.toMatch(/caches\.delete|indexedDB\.deleteDatabase|\.clear\(/);
    expect(await Bun.file(resolve(web, '_headers')).text()).toContain(
      '/sw.js\n  Cache-Control: no-store',
    );
  });
}

test('Studio lets Pages serve the shell on direct visits without a redirect loop', async () => {
  const dir = resolve(import.meta.dir, '../studio/.bloom/dist/web');
  // The absence of a top-level 404 page enables the built-in SPA fallback.
  for (const file of ['404.html', '_redirects']) {
    expect(await Bun.file(resolve(dir, file)).exists()).toBe(false);
  }
  expect(await Bun.file(resolve(dir, 'entry.js')).exists()).toBe(true);
});
