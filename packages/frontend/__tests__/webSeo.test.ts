/**
 * @jest-environment node
 *
 * syra.fm is a single-page app, so what crawlers get is decided by the Pages
 * worker (`seo/worker.ts`) over Expo Router's route manifest. These cases run it
 * against the real `app/` directory and the real `public/` shell.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { HEAD_MARKER, renderSitemap, ROOT_MARKER } from '../seo/document';
import { HOME_ABOUT } from '../seo/home';
import { HomeLanding } from '../seo/HomeLanding';
import { PAGES, sitemapPages } from '../seo/pages';
import { canonicalUrl } from '../seo/site';
import { createWorker, type WorkerEnv } from '../seo/worker';

const root = resolve(__dirname, '..');
const { readWebRoutes } = require('../scripts/web-routes') as {
  readWebRoutes: (appDirectory: string) => { pattern: string; regex: string }[];
};
const routes = readWebRoutes(join(root, 'app'));
const shell = readFileSync(join(root, 'public', 'index.html'), 'utf8');
const homeHtml = renderToStaticMarkup(createElement(HomeLanding));
const worker = createWorker(routes, homeHtml);

const FILES: Record<string, string> = {
  '/robots.txt': 'text/plain; charset=utf-8',
  '/sw.js': 'application/javascript',
  '/.well-known/assetlinks.json': 'application/json',
};

/** Pages' asset server: a file by its path, `index.html` for everything else. */
const env: WorkerEnv = {
  ASSETS: {
    fetch: async (request) => {
      const { pathname } = new URL(request.url);
      const type = FILES[pathname];
      return type
        ? new Response('file', { headers: { 'content-type': type } })
        : new Response(shell, {
            headers: { 'content-type': 'text/html; charset=utf-8', etag: '"shell"' },
          });
    },
  },
};

const get = async (path: string, method = 'GET') => {
  const response = await worker.fetch(new Request(`https://syra.fm${path}`, { method }), env);
  return { response, status: response.status, body: await response.text() };
};

const canonicalOf = (html: string) => html.match(/<link rel="canonical" href="([^"]*)"/)?.[1];

describe('web routes', () => {
  it('describes exactly the routes Expo Router derives from app/', () => {
    expect(routes.map((route) => route.pattern).sort()).toEqual(Object.keys(PAGES).sort());
  });

  it.each([
    '/',
    '/browse',
    '/search',
    '/search?q=lofi',
    '/live/',
    '/library',
    '/library/liked',
    '/library/history',
    '/library/queue',
    '/library/uploads',
    '/podcasts',
    '/podcasts/abc',
    '/album/abc',
    '/track/abc?t=42',
    '/playlist/abc',
    '/p/abc',
    '/u/john.doe',
    '/episode/abc',
    '/radio/track/abc',
    '/join-playlist?token=abc',
    '/create-playlist',
    '/upload',
    '/settings',
    '/copyright/report',
    '/?code=abc&state=def',
    '/_sitemap',
  ])('answers %s with 200 HTML', async (path) => {
    const { status, response, body } = await get(path);
    expect(status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('etag')).toBeNull();
    expect(body).not.toContain(HEAD_MARKER);
    expect(body).not.toContain(ROOT_MARKER);
  });

  it.each([
    '/zzz-not-a-route-404',
    '/album',
    '/album/abc/extra',
    '/library/nope',
    '/llms-full.txt',
    '/_expo/static/js/web/gone-0123.js',
    '/.well-known/apple-app-site-association',
  ])('answers %s with a 404 that still carries the app', async (path) => {
    const { status, body } = await get(path);
    expect(status).toBe(404);
    expect(body).toContain('<meta name="robots" content="noindex" />');
    expect(body).toContain('<div id="root"></div>');
    expect(body).not.toContain('rel="canonical"');
  });

  it('serves files as they are', async () => {
    for (const [path, type] of Object.entries(FILES)) {
      const { status, response, body } = await get(path);
      expect([status, response.headers.get('content-type'), body]).toEqual([200, type, 'file']);
    }
  });

  it('answers HEAD with the status and no body', async () => {
    expect(await get('/browse', 'HEAD')).toMatchObject({ status: 200, body: '' });
    expect(await get('/zzz-not-a-route-404', 'HEAD')).toMatchObject({ status: 404, body: '' });
  });
});

describe('served head', () => {
  it('gives each page one canonical on syra.fm, without query or trailing slash', async () => {
    expect(canonicalOf((await get('/?code=abc')).body)).toBe('https://syra.fm/');
    expect(canonicalOf((await get('/track/abc?t=42')).body)).toBe('https://syra.fm/track/abc');
    expect(canonicalOf((await get('/live/')).body)).toBe('https://syra.fm/live');
    const preview = await worker.fetch(new Request('https://syra.pages.dev/browse'), env);
    expect(canonicalOf(await preview.text())).toBe('https://syra.fm/browse');
    expect(canonicalUrl('//evil.example')).toBe('https://syra.fm//evil.example');
  });

  it('gives each page one description, distinct across the indexable ones', async () => {
    const { body } = await get('/browse');
    expect(body.match(/<meta name="description"/g)).toHaveLength(1);
    expect(body).toContain('<title>Browse - Syra</title>');
    const descriptions = Object.values(PAGES)
      .filter((page) => page.indexable)
      .map((page) => page.description);
    expect(new Set(descriptions).size).toBe(descriptions.length);
  });

  it('keeps signed-in screens out of search engines', async () => {
    expect((await get('/library')).body).toContain('content="noindex"');
    expect((await get('/browse')).body).not.toContain('content="noindex"');
  });

  it('declares Syra as an Oxy product, pointing at Oxy by @id', async () => {
    const { body } = await get('/');
    const json = body.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? '';
    const graph = (JSON.parse(json) as { '@graph': Record<string, unknown>[] })['@graph'];
    const oxy = { '@id': 'https://oxy.so/#organization' };
    const syra = { '@id': 'https://syra.fm/#organization' };

    expect(graph.map((node) => node['@id'])).toEqual([
      oxy['@id'],
      syra['@id'],
      'https://syra.fm/#website',
      'https://syra.fm/#app',
    ]);
    expect(graph[0]).toEqual({
      '@type': 'Organization',
      ...oxy,
      name: 'Oxy',
      legalName: 'Oxy Platforms, Inc.',
      url: 'https://oxy.so/',
    });
    expect(graph[1]).toEqual({
      '@type': ['Organization', 'Brand'],
      ...syra,
      name: 'Syra',
      alternateName: 'Syra by Oxy',
      url: 'https://syra.fm/',
      logo: {
        '@type': 'ImageObject',
        url: 'https://syra.fm/icons/icon-512.png',
        width: 512,
        height: 512,
      },
      description: 'Syra is a music and podcast platform for iOS, Android and the web.',
      parentOrganization: oxy,
      sameAs: ['https://github.com/OxyHQ/Syra', 'https://oxy.so/apps/syra/'],
    });
    expect(graph[2]).toMatchObject({ '@type': 'WebSite', publisher: syra });
    expect(graph[3]).toMatchObject({
      '@type': 'SoftwareApplication',
      applicationCategory: 'MultimediaApplication',
      publisher: oxy,
      brand: syra,
    });
    expect(json).not.toMatch(/offers|aggregateRating/);
  });

  it('gives X the same title and description as the page', async () => {
    const { body } = await get('/live');
    expect(body).toContain('<meta name="twitter:title" content="Live - Syra" data-rh="true" />');
    expect(body.match(/<meta name="twitter:description"/g)).toHaveLength(1);
  });

  it('serves the home text visible, as the app keeps drawing it', async () => {
    const { body } = await get('/?code=abc');
    expect(body).toContain(`<div id="root">${homeHtml}</div>`);
    expect(body).not.toContain('seo-prerender-hide');
    expect(body).not.toContain('display:none');
  });

  it('hides the other prerenders in JS browsers but keeps them for crawlers', async () => {
    const { body } = await get('/browse');
    expect(body).toContain('#syra-intro{display:none!important}');
    expect(body).toContain(
      '<noscript><style>#syra-intro{display:flex!important}</style></noscript>',
    );
    // Style must appear before <body (in <head>).
    const styleIdx = body.indexOf('<style id="seo-prerender-hide">');
    expect(styleIdx).toBeGreaterThan(body.indexOf('<head>'));
    expect(styleIdx).toBeLessThan(body.indexOf('<body'));
  });
});

/** The words a crawler reads inside `#root`. */
const introText = (html: string) =>
  (html.match(/<div id="root"><div[^>]*>([\s\S]*)<\/div><\/div>/)?.[1] ?? '')
    .replace(/<[^>]*>/g, ' ')
    .trim();

describe('served text', () => {
  it.each(sitemapPages())('puts the %s heading and copy inside #root', async (path, landing) => {
    const { body } = await get(path);
    expect(body.match(/<h1/g)).toHaveLength(1);
    const text = introText(body);
    expect(text).toContain(landing.heading);
    expect(text.split(/\s+/).length).toBeGreaterThan(20);
    expect(body).toContain('id="syra-intro"');
    expect(body).not.toContain('content="noindex"');
  });

  it('titles and heads the home page with the brand and what it is', async () => {
    const { body } = await get('/');
    expect(body).toContain('<title>Syra: music, podcasts and live audio rooms | Oxy</title>');
    expect(body).toContain('>Syra, music and podcasts by Oxy</h1>');
  });

  it('answers what Syra is in 300 to 500 words under question headings', async () => {
    const { body } = await get('/');
    const about = HOME_ABOUT.flatMap(({ paragraphs }) => paragraphs);
    const words = about.join(' ').split(/\s+/).length;
    expect(words).toBeGreaterThanOrEqual(300);
    expect(words).toBeLessThanOrEqual(500);
    expect(HOME_ABOUT.every(({ heading }) => heading.endsWith('?'))).toBe(true);
    expect(body.match(/<h2/g)).toHaveLength(HOME_ABOUT.length);

    const visible = introText(body).replace(/\s+/g, ' ');
    expect(visible.length).toBeGreaterThanOrEqual(3000);
  });

  it('closes the home page with a footer naming Oxy, the legal pages and the code', async () => {
    const { body } = await get('/');
    const footer = body.match(/<footer[\s\S]*<\/footer>/)?.[0] ?? '';
    expect(footer).toContain(
      'Syra is made by <a href="https://oxy.so/" style="color:inherit">Oxy</a>.',
    );
    expect([...footer.matchAll(/href="([^"]*)"/g)].map((match) => match[1])).toEqual([
      'https://oxy.so/',
      'https://oxy.so/transparency/legal/privacy/',
      'https://oxy.so/transparency/legal/terms/',
      'https://github.com/OxyHQ/Syra',
    ]);
    expect((await get('/browse')).body).not.toContain('<footer');
  });

  it('keeps words that do not describe Syra out of its copy', async () => {
    expect((await get('/')).body).not.toMatch(/open.source|ad.free|no ads/i);
  });

  it('leaves #root empty everywhere else', async () => {
    for (const path of ['/search', '/library', '/track/abc']) {
      expect((await get(path)).body).toContain('<div id="root"></div>');
    }
  });
});

describe('crawler files', () => {
  const sitemap = renderSitemap();
  const sitemapUrls = sitemapPages().map(([path]) => canonicalUrl(path));
  const matches = (url: string) =>
    routes.some((route) => new RegExp(route.regex).test(new URL(url).pathname));

  it('lists only real, indexable, parameterless pages in the sitemap', () => {
    const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1] ?? '');
    expect(urls).toEqual(sitemapUrls);
    expect(urls).toContain('https://syra.fm/');
    expect(urls.every(matches)).toBe(true);
    expect(urls.join()).not.toMatch(/library|settings|search|\[/);
  });

  it('dates every sitemap entry', () => {
    const dates = [...sitemap.matchAll(/<lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod>/g)];
    expect(dates).toHaveLength(sitemapUrls.length);
  });

  it('gives every indexable, parameterless page its own text', () => {
    const bare = Object.entries(PAGES).filter(
      ([pattern, page]) => page.indexable && !pattern.includes('[') && !page.landing,
    );
    expect(bare).toEqual([]);
  });

  it('turns training crawlers away and nobody else', () => {
    const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
    const groups = robots.split(/\n\s*\n/);
    const blocked = groups
      .filter((group) => /^Disallow: \/$/m.test(group))
      .flatMap((group) => [...group.matchAll(/^User-agent: (.+)$/gm)].map((match) => match[1]));
    expect([...new Set(blocked)].sort()).toEqual(
      [
        'Amazonbot',
        'Applebot-Extended',
        'AwarioRssBot',
        'AwarioSmartBot',
        'BorderxBot',
        'Bytespider',
        'CCBot',
        'CitibotSiteCrawler',
        'ClaudeBot',
        'Claude-Web',
        'Cotoyogi',
        'Diffbot',
        'FishBot',
        'GPTBot',
        'Google-CloudVertexBot',
        'GoogleOther',
        'ICC-Crawler',
        'KimiBot',
        'MistralAI-Training',
        'NavuBot',
        'QualifiedBot',
        'SemrushBot-SWA',
        'WARDBot',
        'anthropic-ai',
        'atlassian-bot',
        'cohere-ai',
        'magpie-crawler',
        'meta-externalagent',
        'omgili',
      ].sort(),
    );
    expect(blocked).not.toContain('Baiduspider');
    expect(blocked).not.toContain('PetalBot');
  });

  it('states the content signals in one group for every crawler', () => {
    const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
    expect(robots.match(/^User-agent: \*$/gm)).toHaveLength(1);
    expect(robots).toContain(
      'User-agent: *\nContent-Signal: search=yes,ai-train=no,use=reference\nAllow: /\n',
    );
  });

  it('lets Google-Extended in', () => {
    const robots = readFileSync(join(root, 'public', 'robots.txt'), 'utf8');
    expect(robots).toMatch(/^User-agent: Google-Extended\nAllow: \/$/m);
    expect(robots.match(/^User-agent: Google-Extended$/gm)).toHaveLength(1);
  });

  it('points robots.txt at the sitemap', () => {
    expect(readFileSync(join(root, 'public', 'robots.txt'), 'utf8')).toContain(
      'Sitemap: https://syra.fm/sitemap.xml',
    );
  });

  it('links llms.txt only to indexable pages of this site', () => {
    const llms = readFileSync(join(root, 'public', 'llms.txt'), 'utf8');
    expect(llms).toMatch(/^# Syra\n\n> /);
    const own = [...llms.matchAll(/\]\((https:\/\/syra\.fm[^)]*)\)/g)].map(
      (match) => match[1] ?? '',
    );
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((url) => !sitemapUrls.includes(url))).toEqual([]);
  });
});
