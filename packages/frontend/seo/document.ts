/**
 * Turns the exported SPA shell (`public/index.html`) into the HTML of one URL.
 * The shell holds two markers, filled here for every page the site serves.
 */
import { HOME_INTRO, PAGES, sitemapPaths, type PageMeta } from './pages';
import { canonicalUrl, SITE_ORIGIN } from './site';

export const HEAD_MARKER = '<!--syra:head-->';
export const ROOT_MARKER = '<!--syra:root-->';

const SITE_NAME = 'Syra';

const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * `data-rh` hands a tag to react-helmet (`components/SEO.tsx`), which then
 * replaces it with the screen's own instead of adding a second one.
 */
const managedMeta = (attribute: 'name' | 'property', key: string, content: string) =>
  `<meta ${attribute}="${key}" content="${escapeHtml(content)}" data-rh="true" />`;

function structuredData(): string {
  const organization = `${SITE_ORIGIN}/#organization`;
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': organization,
        name: SITE_NAME,
        url: canonicalUrl('/'),
        logo: `${SITE_ORIGIN}/icons/icon-512.png`,
      },
      {
        '@type': 'WebSite',
        '@id': `${SITE_ORIGIN}/#website`,
        name: SITE_NAME,
        url: canonicalUrl('/'),
        description: PAGES['/'].description,
        publisher: { '@id': organization },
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
    url && `<link rel="canonical" href="${escapeHtml(url)}" data-rh="true" />`,
    // Not react-helmet's: it must survive the app mounting.
    !page.indexable && '<meta name="robots" content="noindex" />',
    structuredData(),
  ]
    .filter(Boolean)
    .join('\n    ');
}

/**
 * The home page's text, inside `#root` until React's first render replaces it.
 * The script drops it where the service worker serves this document offline
 * for another path.
 */
const homeIntro = () =>
  `<div id="syra-intro" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;color:#fff;background:linear-gradient(#0b0b0f,#290074);font-family:system-ui,sans-serif">` +
  `<h1 style="margin:0;max-width:20ch;font-size:32px;line-height:1.2">${escapeHtml(HOME_INTRO.heading)}</h1>` +
  `<p style="margin:0;font-size:16px;opacity:.8">${escapeHtml(HOME_INTRO.text)}</p>` +
  `</div><script>location.pathname==="/"||document.getElementById("syra-intro").remove()</script>`;

export function renderDocument(shell: string, page: PageMeta, pathname: string | null): string {
  // Replacer functions: a `$` in the text must stay a `$`.
  return shell
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`)
    .replace(HEAD_MARKER, () => headTags(page, pathname))
    .replace(ROOT_MARKER, () => (pathname === '/' ? homeIntro() : ''));
}

export function renderSitemap(): string {
  const urls = sitemapPaths()
    .map((path) => `  <url><loc>${escapeHtml(canonicalUrl(path))}</loc></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}
