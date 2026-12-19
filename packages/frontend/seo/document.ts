/**
 * Turns the exported SPA shell (`public/index.html`) into the HTML of one URL.
 * The shell holds two markers, filled here for every page the site serves.
 */
import { HOME_ABOUT, HOME_HEADING, SYRA_DEFINITION } from './home';
import { PAGES, sitemapPages, type Landing, type PageMeta, type PageSection } from './pages';
import { canonicalUrl, SITE_ORIGIN, SOURCE_URL, HOME_LINKS, FOOTER_LINKS, MAKER } from './site';

export const HEAD_MARKER = '<!--syra:head-->';
export const ROOT_MARKER = '<!--syra:root-->';

const SITE_NAME = 'Syra';

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const managedMeta = (attribute: 'name' | 'property', key: string, content: string) =>
  `<meta ${attribute}="${key}" content="${escapeHtml(content)}" />`;

/** Oxy's node, identical on every Oxy product; products point at it by `@id` only. */
const OXY_ID = 'https://oxy.so/#organization';

function structuredData(): string {
  const oxy = { '@id': OXY_ID };
  const syra = { '@id': `${SITE_ORIGIN}/#organization` };
  const url = canonicalUrl('/');
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        ...oxy,
        name: 'Oxy',
        legalName: 'Oxy Platforms, Inc.',
        url: 'https://oxy.so/',
      },
      {
        '@type': ['Organization', 'Brand'],
        ...syra,
        name: SITE_NAME,
        alternateName: `${SITE_NAME} by Oxy`,
        url,
        logo: {
          '@type': 'ImageObject',
          url: `${SITE_ORIGIN}/icons/icon-512.png`,
          width: 512,
          height: 512,
        },
        description: SYRA_DEFINITION,
        parentOrganization: oxy,
        sameAs: [SOURCE_URL, 'https://oxy.so/apps/syra/'],
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_ORIGIN}/#website`,
        name: SITE_NAME,
        url,
        inLanguage: 'en',
        publisher: syra,
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${SITE_ORIGIN}/#app`,
        name: SITE_NAME,
        url,
        applicationCategory: 'MultimediaApplication',
        operatingSystem: 'Web',
        publisher: oxy,
        brand: syra,
      },
    ],
  };
  return `<script type="application/ld+json">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`;
}

/** `pathname` is null for a page that does not exist: it gets no canonical URL. */
function headTags(page: PageMeta, pathname: string | null): string {
  const url = pathname === null ? null : canonicalUrl(pathname);
  return [
    managedMeta('name', 'description', page.description),
    managedMeta('property', 'og:type', 'website'),
    managedMeta('property', 'og:title', page.title),
    managedMeta('property', 'og:description', page.description),
    url && managedMeta('property', 'og:url', url),
    managedMeta('name', 'twitter:card', 'summary_large_image'),
    managedMeta('name', 'twitter:title', page.title),
    managedMeta('name', 'twitter:description', page.description),
    url && `<link rel="canonical" href="${escapeHtml(url)}" />`,
    // Keep private pages out of search, including before hydration.
    !page.indexable && '<meta name="robots" content="noindex" />',
    structuredData(),
  ]
    .filter(Boolean)
    .join('\n    ');
}

const anchor = (href: string, label: string) =>
  `<a href="${escapeHtml(href)}" style="color:inherit">${escapeHtml(label)}</a>`;

/** The other sitemap pages and the two sites the copy names. */
const links = (pathname: string) =>
  [
    ...sitemapPages()
      .filter(([path]) => path !== pathname)
      .map(([path]) => [path, PAGES[path]?.title ?? SITE_NAME]),
    ['https://studio.syra.fm/', 'Syra Studio'],
    ['https://www.npmjs.com/package/@syra.fm/sdk', '@syra.fm/sdk'],
  ]
    .map(([href = '', label = '']) => anchor(href, label))
    .join(' ');

const section = ({ heading, paragraphs }: PageSection) =>
  [
    heading && `<h2 style="margin:24px 0 0;font-size:20px">${escapeHtml(heading)}</h2>`,
    ...paragraphs.map((text) => `<p style="margin:12px 0 0;opacity:.8">${escapeHtml(text)}</p>`),
  ]
    .filter(Boolean)
    .join('');

/** Render the same content as HomeAbout.bloom, including without JavaScript. */
export function homeHtml(): string {
  const anchors = (items: { href: string; label: string }[]) =>
    items.map(({ href, label }) => anchor(href, label)).join(' ');
  return [
    '<div id="syra-intro"><main style="margin:auto;max-width:640px">',
    `<h1>${escapeHtml(HOME_HEADING)}</h1>`,
    ...HOME_ABOUT.map(section),
    `<nav>${anchors(HOME_LINKS)}</nav></main>`,
    `<footer>${escapeHtml(MAKER.prefix)}${anchor(MAKER.href, MAKER.name)}. ${anchors(FOOTER_LINKS)}</footer></div>`,
  ].join('');
}

const intro = (landing: Landing, pathname: string) =>
  '<div id="syra-intro">' +
  `<main style="margin:auto;max-width:640px">` +
  `<h1 style="margin:0;font-size:32px;line-height:1.2">${escapeHtml(landing.heading)}</h1>` +
  landing.sections.map(section).join('') +
  `<nav style="display:flex;flex-wrap:wrap;gap:16px;margin-top:24px">${links(pathname)}</nav>` +
  `</main></div>`;

export function renderDocument(
  shell: string,
  page: PageMeta,
  pathname: string | null,
  homeHtml: string,
): string {
  const path = pathname === null ? null : new URL(canonicalUrl(pathname)).pathname;
  // Replacer functions: a `$` in the text must stay a `$`.
  return shell
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace(HEAD_MARKER, () => headTags(page, pathname))
    .replace(ROOT_MARKER, () => {
      if (path === '/') return homeHtml;
      return page.landing && path ? intro(page.landing, path) : '';
    });
}

export function renderSitemap(): string {
  const urls = sitemapPages()
    .map(
      ([path, { updated }]) =>
        `  <url><loc>${escapeHtml(canonicalUrl(path))}</loc><lastmod>${updated}</lastmod></url>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
