/**
 * What syra.fm's home page says about Syra: the served HTML (`seo/worker.ts`)
 * and the web app (`bloom/listener/HomeAbout.bloom`) render the same text, so a
 * visitor and a crawler read one page. Kept free of imports: the app bundles it,
 * in a chunk of its own.
 *
 * Every claim comes from the README, `docs/` or the app's own strings.
 */
export const HOME_HEADING = 'Syra, music and podcasts by Oxy';

/** The product's one-line definition, also its JSON-LD description. */
export const SYRA_DEFINITION = 'Syra is a music and podcast platform for iOS, Android and the web.';

export const HOME_ABOUT: { heading: string; paragraphs: string[] }[] = [
  {
    heading: 'What is Syra?',
    paragraphs: [
      `${SYRA_DEFINITION} It is made by Oxy. Artists upload their own work, listeners stream it, and live audio rooms run on top of the same catalogue, so an album, a show and a live conversation all sit in one app and one library.`,
    ],
  },
  {
    heading: 'Where does the music on Syra come from?',
    paragraphs: [
      'Every track is Syra hosted, and music enters through exactly one path: a creator uploads it, it is transcoded for streaming, and it becomes playable. A track removed for copyright is neither listed nor playable, and anyone can report a violation, with or without an account.',
    ],
  },
  {
    heading: 'What can you do with music on Syra?',
    paragraphs: [
      'Browse music by genre, search for tracks, albums, artists and playlists, start a song or artist radio, and see lyrics and credits. Playlists can be public, private or unlisted, and their owner can invite editors and viewers. You can follow artists, save albums and liked songs, and share a link to a track that opens at the moment you choose. You can keep your own MP3, FLAC, OGG, M4A and WAV files in a private locker that only you can hear, and move playback between your signed-in devices.',
    ],
  },
  {
    heading: 'How do podcasts work on Syra?',
    paragraphs: [
      'Syra mirrors podcasts from external RSS feeds. Find a show, subscribe to it and continue listening to the episodes you started, with chapters and transcripts where an episode has them. Creators manage their own shows and episodes in Syra Studio.',
    ],
  },
  {
    heading: 'What are live audio rooms on Syra?',
    paragraphs: [
      'Drop into a room, or start your own, now or on a schedule, and invite people to listen and talk. Live rooms are part of the same app as the music and podcasts, so there is nothing else to set up.',
    ],
  },
  {
    heading: 'Who is Syra for?',
    paragraphs: [
      'Syra is for listeners who want music, podcasts and live conversation in one place. It is for artists and podcasters, who use Syra Studio, the creator portal, to upload music, run insights, manage shows and go live. And it is for developers, who can read the public catalogue with the @syra.fm/sdk package, which also carries the live rooms engine.',
    ],
  },
  {
    heading: 'Which platforms does Syra run on?',
    paragraphs: [
      'Syra is built for iOS, Android and the web from one codebase. In a browser, open syra.fm; the web version can also be installed like an app. Signed Android builds are published on the releases page of the project on GitHub. Signed in, your playlists and library follow you from one device to another.',
    ],
  },
  {
    heading: 'How does signing in with an Oxy account work?',
    paragraphs: [
      'You can browse the catalogue without an account. To play tracks, build playlists, keep a library or upload files, sign in with an Oxy account, the same account you use across Oxy apps. The sign-in dialog opens inside Syra, and Syra Studio uses that account for creators too.',
    ],
  },
  {
    heading: "Where is Syra's source code?",
    paragraphs: [
      'The code is on GitHub at OxyHQ/Syra and is source-available under the Breathe License 1.0. The listener app, the API, Syra Studio and the public SDK live in that one repository.',
    ],
  },
];
