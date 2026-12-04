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
