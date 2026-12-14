/**
 * syra.fm's public identity, for both the app (`components/SEO.tsx`) and the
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
  { label: 'Privacy', href: 'https://oxy.so/transparency/legal/privacy/' },
  { label: 'Terms', href: 'https://oxy.so/transparency/legal/terms/' },
  { label: 'Source code', href: SOURCE_URL },
];
