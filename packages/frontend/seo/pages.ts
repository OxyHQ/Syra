/**
 * What the served HTML says about each route in `app/`: its title, description
 * and whether search engines may index it. Whether a path EXISTS is not decided
 * here but by Expo Router's route manifest (`scripts/web-routes.js`);
 * `__tests__/webSeo.test.ts` holds the two to the same set of routes.
 *
 * Build and edge code only: it carries the whole English locale, so the app must
 * not import it.
 */
import en from '../locales/en.json';

export interface PageMeta {
  title: string;
  description: string;
  indexable: boolean;
}

const publicPage = (title: string, description: string): PageMeta => ({
  title,
  description,
  indexable: true,
});

/** A screen that only means something to the person signed in. */
const privatePage = (title: string, description: string): PageMeta => ({
  title,
  description,
  indexable: false,
});

/** A page about one catalogue item; the app swaps in its name once loaded. */
const itemPage = (description: string): PageMeta => publicPage(en.seo.defaultTitle, description);

/** The home copy also shown in the served HTML before the app mounts. */
export const HOME_INTRO = {
  heading: en.home.seo.description,
  text: en.seo.defaultDescription,
};

export const NOT_FOUND_PAGE = privatePage(en.seo.notFound.title, en.seo.notFound.description);

/** Keyed by Expo Router's path pattern. Order is the sitemap's. */
export const PAGES: Record<string, PageMeta> = {
  '/': publicPage(en.home.seo.title, en.seo.defaultDescription),
  '/browse': publicPage(en.browse.seo.title, en.browse.seo.description),
  '/search': publicPage(en.search.seo.title, en.search.seo.description),
  '/podcasts': publicPage(en.podcasts.seo.title, en.podcasts.seo.description),
  '/live': publicPage(en.live.seo.title, en.live.seo.description),
  '/copyright/report': publicPage(en.copyright.seo.title, en.common.reportCopyright),

  '/album/[id]': itemPage('Listen to this album on Syra.'),
  '/track/[id]': itemPage('Listen to this track on Syra.'),
  '/playlist/[id]': itemPage('Listen to this playlist on Syra.'),
  '/p/[id]': itemPage('Artist profile on Syra.'),
  '/podcasts/[id]': itemPage('Listen to this podcast on Syra.'),
  '/episode/[id]': itemPage('Listen to this podcast episode on Syra.'),
  '/radio/[...seed]': itemPage('Listen to a radio station on Syra.'),
  '/u/[username]': itemPage('A listener profile on Syra.'),

  '/library': privatePage(en.library.seo.title, en.library.seo.description),
  '/library/liked': privatePage(en.liked.seo.title, en.liked.seo.description),
  '/library/history': privatePage(en.seo.defaultTitle, 'Your listening history on Syra.'),
  '/library/queue': privatePage(en.seo.defaultTitle, 'Your play queue on Syra.'),
  '/library/uploads': privatePage(en.uploads.locker.seo.title, en.uploads.locker.seo.description),
  '/upload': privatePage(en.uploads.seo.title, en.uploads.seo.description),
  '/create-playlist': privatePage(en.createPlaylist.seo.title, en.createPlaylist.seo.description),
  '/join-playlist': privatePage(en.seo.defaultTitle, 'Accept an invitation to a Syra playlist.'),
  '/settings': privatePage(en.settings.seo.title, en.settings.seo.description),
  // Expo Router's generated route list.
  '/_sitemap': privatePage(en.seo.defaultTitle, en.seo.defaultDescription),
};

/** The pages a crawler can be pointed at: indexable, with no parameter to fill in. */
export function sitemapPaths(): string[] {
  return Object.entries(PAGES)
    .filter(([pattern, page]) => page.indexable && !pattern.includes('['))
    .map(([pattern]) => pattern);
}
