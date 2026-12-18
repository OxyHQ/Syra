import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { HOME_ABOUT, HOME_HEADING } from '../../packages/frontend/seo/home';
import { FOOTER_LINKS, HOME_LINKS, MAKER } from '../../packages/frontend/seo/site';

import { prepareFallback } from './budget.mjs';

prepareFallback();

// The crawler and the client should read the same introduction and legal links.
// Generate only that view. Importing the SEO tables would pull in a whole locale.
const text = (value) => `Text(${JSON.stringify(value)})`;
const link = ({ label, href }) => {
  const value = label === '@syra.fm/sdk' ? 'Text(sdkName)' : text(label);
  return `${value}.link(${JSON.stringify(href)})`;
};
const view = [
  'import OxyHost',
  '',
  'struct HomeAbout: View {',
  '  private let sdkName = "@syra.fm/sdk"',
  '  var body: some View {',
  '    VStack(alignment: .leading, spacing: .md) {',
  '      if !syra.account.isSignedIn {',
  `        ${text(HOME_HEADING)}.font(.title1)`,
  ...HOME_ABOUT.flatMap(({ heading, paragraphs }) => [
    `        ${text(heading)}.font(.title2)`,
    ...paragraphs.map((value) => `        ${text(value)}`),
  ]),
  ...HOME_LINKS.map((entry) => `        ${link(entry)}`),
  '      }',
  `      ${link({ label: MAKER.prefix + MAKER.name, href: MAKER.href })}`,
  ...FOOTER_LINKS.map((entry) => `      ${link(entry)}`),
  '    }',
  '    .frame(width: .full)',
  '  }',
  '}',
  '',
].join('\n');
writeFileSync(resolve(import.meta.dir, '../listener/HomeAbout.bloom'), view);

// Reuse the checked-in app art, including the launcher layers.
for (const [app, project] of [
  ['listener', 'frontend'],
  ['studio', 'studio'],
]) {
  const dir = resolve(import.meta.dir, '..', app);
  const { icon, adaptiveIcon } = JSON.parse(readFileSync(resolve(dir, 'bloom.json'), 'utf8')).app;
  mkdirSync(resolve(dir, 'assets/brand'), { recursive: true });
  for (const file of [icon, ...Object.values(adaptiveIcon)]) {
    copyFileSync(
      resolve(import.meta.dir, '../../packages', project, 'assets/images', basename(file)),
      resolve(dir, file),
    );
  }
}

// Only carry the labels used by the Bloom apps. Reuse editorial translations,
// including the repository's regional variants of Portuguese and Chinese.
const source = resolve(import.meta.dir, '../../packages/frontend/locales');
const keys = [
  'settings.preferences.colorMode',
  'settings.options.system',
  'settings.options.light',
  'settings.options.dark',
  'settings.preferences.language',
  'settings.groups.privacy',
  'settings.privacy.profileVisibility',
  'common.private',
  'settings.options.followers',
  'common.public',
  'settings.privacy.showContactInfo',
  'settings.privacy.showOnlineStatus',
  'common.save',
  'settings.alerts.privacyError',
  'settings.about.terms',
  'settings.about.privacyPolicy',
  'common.nextTrack',
  'common.confirm',
  'common.retryHint',
  'listener.moveUp',
  'listener.moveDown',
  'listener.remove',
  'listener.clearQueue',
  'listener.savedQueue',
  'listener.pause',
  'listener.shuffleQueue',
  'listener.repeat',
  'listener.mode_all',
  'listener.mode_one',
  'listener.mode_on',
  'listener.mode_off',
  'common.playItem',
  'common.removeFromLibrary',
  'common.saveToLibrary',
  'common.playbackFailed',
  'common.success',
  'common.cancel',
  'common.title',
  'createPlaylist.descriptionPlaceholder',
  'createPlaylist.namePlaceholder',
  'episode.resume',
  'episode.chapters',
  'episode.transcript',
  'episode.viewTranscript',
  'episode.untitledChapter',
  'home.toasts.addedToQueue',
  'home.toasts.addToQueueFailed',
  'listener.addQueue',
  'listener.playNext',
  'listener.lyrics',
  'listener.lyricsFailed',
  'listener.lyricsSource',
  'listener.seekLyric',
  'lyrics.unavailable',
  'trackActions.addToPlaylist',
  'addToPlaylist.create',
  'addToPlaylist.loadError',
  'state.empty_state',
  'state.processing',
  'uploads.pick',
  'uploads.submit_one',
  'uploads.title',
  'uploads.uploading',
  'uploads.toasts.oneDone',
  'collaboration.accept',
  'common.albums',
  'common.artists',
  'common.home',
  'common.madeForYou',
  'common.playlists',
  'common.podcast',
  'common.podcasts',
  'common.popularTracks',
  'common.previous',
  'common.signIn',
  'common.tracks',
  'copyright.searchError',
  'copyright.searchPlaceholder',
  'copyright.submit',
  'copyright.submitError',
  'copyright.submitted',
  'copyright.title',
  'home.errors.homeFeed',
  'home.sections.jumpBackIn',
  'home.sections.yourPlaylists',
  'home.signedOut.recentTitle',
  'home.signedOut.recentSubtitle',
  'home.sections.popularAlbums',
  'home.sections.popularArtists',
  'library.continueListening',
  'library.likedSongs',
  'library.title',
  'listener.history',
  'listener.play',
  'listener.queue',
  'live.title',
  'notFound.title',
  'radio.label',
  'search.browse',
  'search.errors.title',
  'search.placeholder',
  'settings.account.manage',
  'settings.logOut',
  'settings.groups.playback',
  'settings.title',
  'sidebar.createPlaylist',
  'state.no_results',
  'uploads.locker.title',
  'user.notFound',
];
for (const app of ['listener', 'studio']) {
  const dir = resolve(import.meta.dir, '..', app, 'locales');
  mkdirSync(dir, { recursive: true });
  for (const file of readdirSync(source).filter((name) => name.endsWith('.json'))) {
    const locale = JSON.parse(readFileSync(resolve(source, file), 'utf8'));
    const strings = {};
    for (const key of keys) {
      const parts = key.split('.');
      const value = parts.reduce((at, part) => at?.[part], locale);
      if (typeof value !== 'string') throw new Error(`${file} missing ${key}`);
      let group = strings;
      for (const part of parts.slice(0, -1)) group = group[part] ??= {};
      // i18next uses {{name}} while Bloom's named arguments use {name}.
      group[parts.at(-1)] = value.replace(/\{\{(\w+)\}\}/g, '{$1}');
    }
    writeFileSync(
      resolve(dir, `${file.split('-')[0].replace('.json', '')}.json`),
      JSON.stringify({ syra: strings }),
    );
  }
}
