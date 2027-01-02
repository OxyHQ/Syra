# Changelog

## 0.29.0

- **Listening without an account.** A public broadcast can be joined by someone who is
  not signed in: `useRoomConnection` reports `anonymous` (no socket, nothing to join),
  `useRoomAudio` asks the token route, which answers a subscribe-only LiveKit token, and
  `LiveRoomSheet` hides the participant count it cannot know.
- **`LevelBars`**: a level indicator in the room panel whose bars move only while audio
  is arriving (LiveKit connected and a speaker or station above the speaking threshold).
- `RoomRadio` carries `playback` (`direct` | `ingress`) and `streamUrl` (direct only).

## 0.28.0

- Rooms carry a `category` and a `language`. `CreateRoomSheet` has a picker for each
  (left empty, the backend takes both from the host's profile), `CreateRoomData` accepts
  them, and `roomsService.getRooms` takes `category`, `language`, `preferLanguage` and
  `sort` filters. `ROOM_CATEGORIES` and `RoomCategory` are exported.
- A room that is an official radio broadcast carries `radio` (`{ id, stationName,
  officialSiteUrl }`; never the stream URL). `LiveRoomSheet` shows `RadioNotice` for it:
  who the broadcast is from, that it is played from its website, and a link to the
  official site and, for a station that broadcasts under a licence that asks to be
  credited, the licence (`radio.licence`, `{ name, url }`), linked. Strings are `agora.radio.*`, `agora.category.*` and `agora.language.*`;
  a host with a translator injects `t`, others get the English copy.

## 0.27.2

- Accept `@oxy.so/services` 18.x and retain support for React Services 13.x through 16.x.
  Services 17.x does not export the `@oxy.so/services/ui/client` entry point that supplies `useAuth`.

## 0.27.1

- The live-rooms UI draws its MaterialCommunityIcons from a subset of its own
  (`SyraLiveMaterialCommunityIcons`, `scripts/generate-live-icon-font.mjs`): the
  67 glyphs it uses, with the same outlines at the same code points, so every
  icon draws the same pixels. `@expo/vector-icons/MaterialCommunityIcons` put the
  whole family in every app that mounts live rooms: its 182 KB glyph map in the
  JavaScript (Mention's Android bundle) and its 1.31 MB font. Now that is a
  67-entry map and a 10.8 KB font. A glyph name outside the subset does not
  typecheck, and `liveIconSubset.test.ts` fails when a source names one or the
  font no longer matches its manifest. The subset is one module,
  `live/icons/liveIconSet`: an app that ships the full family anyway can resolve
  it to `@expo/vector-icons/MaterialCommunityIcons` and carry one map (syra.fm
  does, in its `metro.config.js`).

## 0.27.0

Breaking (the 0.x breaking bump): the live-rooms UI no longer uses NativeWind,
so an app on Bloom 23, which drops NativeWind, draws it unchanged.

- The components style with React Native styles over Bloom's colour tokens
  (`createTokenStyles` from `@oxy.so/bloom/theme`) instead of `className`. The
  look is the same: each converted element was rendered before and after, light
  and dark, native and web, and compared.
- New optional peer `@oxy.so/bloom` `>=23.0.0` (the live-rooms entry needs it;
  the headless client does not).
- `LiveConfig.dockClassName` is removed. A host whose web shell scrolls the
  document passes `documentScroll: true` (it was `dockClassName: 'web:fixed'`):
  the dock and its backdrop pin to the viewport with `position: fixed` on the
  web, and nothing changes on native.
- `@oxy.so/services` 15 is admitted (`>=13.0.0 <16.0.0`).
- It is built, typechecked and tested against `@oxy.so/bloom` 23.9.1 and
  `@oxy.so/services` 15.0.0, its dev dependencies.
- The `nativewind` dev dependency and its `nativewind/types` reference are gone.

## 0.26.0

Breaking: the external episode lane is removed. Syra now writes and voices
podcast episodes itself (`POST /api/podcasts/:id/episodes/generate`, and the
`generate-episode` tool of its MCP server at `api.syra.fm/mcp`), so the API
endpoints these methods called are gone.

- Removed `createEpisodeDraft`, `ingestEpisode` and `abandonEpisodeIngest`, and
  the types `EpisodeDraft`, `CreateEpisodeDraftInput` and `IngestEpisodeInput`
  (and `episodeDraftSchema` from `@syra.fm/sdk/schemas`). The server routes
  `POST /api/podcasts/:id/episodes/draft` and `POST
  /api/podcasts/episodes/:id/ingest` (with `/ingest/upload` and
  `/ingest/abandon`) no longer exist.
- Removed `aliaSeriesId` from `CreatePodcastInput`, and `imageFileId` from
  `CreatePodcastInput` and `UpdatePodcastInput`: a cover is an image id from
  `uploadPodcastImage`.
- Removed `audioMimeType` from `@syra.fm/sdk/upload`, and `payloadBlob` is no
  longer exported from it; `sendAudioUpload` is unchanged.
