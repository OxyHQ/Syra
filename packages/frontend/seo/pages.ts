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

export interface PageSection {
  heading?: string;
  paragraphs: string[];
}

/**
 * The text a sitemap page serves inside `#root` until the app renders. Every
 * claim comes from the README, `docs/` or the app's own strings.
 */
export interface Landing {
  /** The sitemap's `lastmod`: set it to the day this page's text changes. */
  updated: string;
  heading: string;
  sections: PageSection[];
}

export interface PageMeta {
  title: string;
  description: string;
  indexable: boolean;
  landing?: Landing;
}

const publicPage = (title: string, description: string, landing?: Landing): PageMeta => ({
  title,
  description,
  indexable: true,
  landing,
});

/** A screen that only means something to the person using it. */
const privatePage = (title: string, description: string): PageMeta => ({
  title,
  description,
  indexable: false,
});

/** A page about one catalogue item; the app swaps in its name once loaded. */
const itemPage = (description: string): PageMeta => publicPage(en.seo.defaultTitle, description);

const HOME: Landing = {
  updated: '2026-12-04',
  heading: en.home.seo.description,
  sections: [
    {
      paragraphs: [
        en.seo.defaultDescription,
        'Syra is a music and podcast platform for iOS, Android and the web. Artists upload their own work, listeners stream it, and live audio rooms run on top of the same catalogue.',
      ],
    },
    {
      heading: 'Music',
      paragraphs: [
        'Every track is Syra hosted, and music enters through exactly one path: a creator uploads it, it is transcoded for streaming, and it becomes playable.',
        'Browse music by genre, search for tracks, albums, artists and playlists, start a song or artist radio, and see lyrics and credits. Sign in to build playlists and find them on every device. A playlist can be public, private or unlisted, and its owner can invite editors and viewers.',
      ],
    },
    {
      heading: 'Podcasts',
      paragraphs: [
        `${en.podcasts.seo.description}. Find a podcast, subscribe to a show and continue listening to the episodes you started.`,
      ],
    },
    {
      heading: 'Live audio rooms',
      paragraphs: [`${en.live.subtitle} Start a room and invite people to listen and talk.`],
    },
    {
      heading: 'For creators and developers',
      paragraphs: [
        'Syra Studio is the creator portal: register and upload music, run insights, manage podcast shows and episodes, and go live. The public SDK, @syra.fm/sdk, is a headless catalogue client plus the live rooms engine.',
      ],
    },
  ],
};

const BROWSE: Landing = {
  updated: '2026-12-04',
  heading: en.browse.seo.description,
  sections: [
    {
      paragraphs: [
        en.catalog.empty.subtitle,
        'Artists upload their own work, listeners stream it, and live audio rooms run on top of the same catalogue.',
      ],
    },
  ],
};

const PODCASTS: Landing = {
  updated: '2026-12-04',
  heading: en.podcasts.seo.description,
  sections: [
    {
      paragraphs: [
        'Find a podcast, subscribe to a show and continue listening to the episodes you started.',
        'Syra mirrors podcasts from external RSS feeds, and creators manage their own shows and episodes in Syra Studio.',
      ],
    },
  ],
};

const LIVE: Landing = {
  updated: '2026-12-04',
  heading: en.live.seo.description,
  sections: [
    {
      paragraphs: [
        `${en.live.subtitle} Start a room and invite people to listen and talk, now or on a schedule.`,
        'Live audio rooms run on top of the same catalogue as the music and podcasts on Syra.',
      ],
    },
  ],
};

const COPYRIGHT: Landing = {
  updated: '2026-12-04',
  heading: en.copyright.title,
  sections: [{ paragraphs: [en.copyright.intro] }],
};

export const NOT_FOUND_PAGE = privatePage(en.seo.notFound.title, en.seo.notFound.description);

/** Keyed by Expo Router's path pattern. Order is the sitemap's. */
export const PAGES: Record<string, PageMeta> = {
  '/': publicPage(en.home.seo.title, en.seo.defaultDescription, HOME),
  '/browse': publicPage(en.browse.seo.title, en.browse.seo.description, BROWSE),
  '/podcasts': publicPage(en.podcasts.seo.title, en.podcasts.seo.description, PODCASTS),
  '/live': publicPage(en.live.seo.title, en.live.seo.description, LIVE),
  '/copyright/report': publicPage(en.copyright.seo.title, en.common.reportCopyright, COPYRIGHT),
  // Results only the app can draw: nothing here to index.
  '/search': privatePage(en.search.seo.title, en.search.seo.description),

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
export function sitemapPages(): [path: string, landing: Landing][] {
  return Object.entries(PAGES).flatMap(([pattern, page]): [string, Landing][] =>
    page.indexable && page.landing ? [[pattern, page.landing]] : [],
  );
}
