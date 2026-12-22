/**
 * syra.fm's public identity, for both the app (`bloom/listener/HomeAbout.bloom`) and the
 * served HTML (`seo/worker.ts`). Kept free of other imports: the app bundles it.
 */
export const SITE_ORIGIN = 'https://syra.fm';

/** The one indexable URL of a path: own domain, no query, no trailing slash. */
export function canonicalUrl(pathname: string): string {
  const url = new URL(SITE_ORIGIN);
  url.pathname = pathname.replace(/(?!^)\/+$/, '');
  return url.href;
}

export const SOURCE_URL = 'https://github.com/OxyHQ/Syra';

/** The home page's footer: who makes Syra, then the legal pages and the code. */
export const MAKER = { prefix: 'Syra is made by ', name: 'Oxy', href: 'https://oxy.so/' };

export const FOOTER_LINKS = [
  { label: 'Built by Oxy', href: 'https://oxy.so/' },
  { label: 'Mention', href: 'https://mention.org/' },
  { label: 'Privacy', href: 'https://oxy.so/transparency/legal/privacy/' },
  {
    label: 'Consumer Health Data Privacy',
    href: 'https://oxy.so/transparency/legal/health-privacy/',
  },
  { label: 'Terms', href: 'https://oxy.so/transparency/legal/terms/' },
  { label: 'Source code', href: SOURCE_URL },
];

/** The links the home page's text ends with: this site's pages, then the two the copy names. */
export const HOME_LINKS = [
  { label: 'Browse', href: '/browse' },
  { label: 'Podcasts', href: '/podcasts' },
  { label: 'Live', href: '/live' },
  { label: 'Report a copyright violation', href: '/copyright/report' },
  { label: 'Syra Studio', href: 'https://studio.syra.fm/' },
  { label: '@syra.fm/sdk', href: 'https://www.npmjs.com/package/@syra.fm/sdk' },
];
