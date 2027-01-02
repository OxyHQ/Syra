# Radio rooms

An official radio station's stream, played in a Live Room. Syra does not make the
broadcast: it plays the station's own stream, says whose it is, links to the
station's site and lets its owner, or an admin, take the room down. Anyone else uses the
takedown form on oxy.so.

## How the audio travels

There is no new audio path. A radio room starts the same **LiveKit URL ingress** a
host's "add a stream" uses (`applyUrlIngressToRoom`, `routes/rooms.routes.ts`),
after the same SSRF-guarded probe (`validatePlayableAudioUrl`, which for a station URL also admits an unprivileged port such as Icecast's 8000: `PortPolicy` `stream` in `utils/ssrfGuard.ts`; the address checks are unchanged): LiveKit
(`livekit.oxy.so`) pulls the station's URL and re-publishes it into the room.
**Listeners hear the audio from LiveKit, not from the station's server**, so the
station sees one connection from LiveKit instead of one per listener, and a
listener's address never reaches it. The room is a `broadcast` hosted as the
profile the station is attached to, is never recorded, and is capped at 500
listeners (`RADIO_ROOM_MAX_PARTICIPANTS`).

## Data

- `radio_stations` — one per profile (`profile_oxy_user_id`, an imported profile is
  an Oxy account of type `federated`): name, official site, stream URL, `category`,
  `language`, `licence_name` / `licence_url`, `enabled`, `terms_checked_at`, `admin_disabled_at`, and
  `claimed_by_oxy_user_id` (the real owner once an admin records the claim).
  `enabled` needs `terms_checked_at` and no admin disable, in the database too
  (`radio_stations_enabled_needs_terms_check`).
- `rooms.radio_station_id`, `rooms.category`, `rooms.language` — a room carries its
  station, what it is about and the language spoken. The public room shows
  `radio: { id, stationName, officialSiteUrl, licence? }` and never the stream URL.

## Who can do what (`/api/radio-stations`)

| Who | What |
| --- | --- |
| The claimed owner | `PATCH /:id/owner` `{ enabled }`, `DELETE /:id/owner`, `GET /mine`. Cannot enable a station an admin disabled. |
| `compliance.review` holders | `POST/GET /admin/stations`, `PATCH /admin/stations/:id`, `POST /admin/stations/:id/enable`, `/disable` (instant, and the owner cannot undo it), `DELETE /admin/stations/:id`. |

Attaching a station through the admin route leaves it **off** until `enable`. Nothing attaches or
enables a station by itself: there is no seed, migration or default; the operator command below
is how stations are switched on.

## Attaching a station (admin)

```http
POST https://api.syra.fm/api/radio-stations/admin/stations
Authorization: Bearer <session of a compliance.review holder>
Content-Type: application/json

{
  "profileOxyUserId": "<the profile's Oxy account id>",
  "stationName": "Radio Ejemplo",
  "officialSiteUrl": "https://radio.example.org",
  "streamUrl": "https://stream.example.org/live.mp3",
  "category": "music",
  "language": "es",
  "termsChecked": true
}
```

`category` and `language` left out come from the profile (its primary language and
the host's latest categorised room). `termsChecked: true` records that an admin
confirmed the station's terms allow this; without it the station cannot be enabled.
Then `POST /admin/stations/:id/enable` puts it on air.

## On air by data: the reconciler

A rebroadcast needs no person. A station row (profile, stream, label, licence,
category, language, `enabled`) is enough: the server creates the room hosted as the
profile and keeps it playing, with nobody signed in as the profile and no admin
click. `startRadioReconciler` (`server.ts`) checks every enabled station 15 s after
boot and every minute: a station whose room is live and whose ingress LiveKit reports
taking audio in is left alone; otherwise its stream is probed and the ingress
started again on the same room. A restart needs the station's claim
(`claimRadioStationRestart`, an atomic update), so several API instances restart it
once, and each restart pushes the next one further away: 30 s, 1 min, 2 min ... 15
min (`radioBackoffMs`, stored in `failure_count` / `retry_at`, so it survives deploys).
A station seen playing starts over. LiveKit's `ingress_ended` webhook only makes the
same check at once instead of at the next pass; without the webhook the reconciler
still restarts within a minute. A LiveKit outage is not read as a dead stream.

An admin disable (`admin_disabled_at`, with `enabled` off) is the override: the room
ends at once and nothing restarts it. A restart that fails leaves no dead room listed.

## The operator command

`src/scripts/attachRadioStation.ts` writes the data and puts the stations on air; it is the way
stations are switched on. **Stations live in the database** (one `radio_stations` row per profile),
never in the repository: the command takes its input from outside it, and the server reads
only the table, so adding a station later is one more row. It previews unless given `--apply`
(`--dry-run` wins over `--apply`), is idempotent, and prints each station's room and its Mention
listen URL (`https://mention.org/live-rooms/<room id>`).

One source per run: `--profile=<handle|id> --name=... --site=... --stream=...` (one station, plus
`--category`, `--language`, `--licence-name`, `--licence-url`, `--terms-checked`), or a JSON array
of stations from `--file=<path>`, `--stdin`, `--json='[...]'` or `--url=<https URL>` (a presigned
link). An entry is

```json
{ "profile": "gothamist.com@bsky.social", "stationName": "WNYC FM",
  "officialSiteUrl": "https://www.wnyc.org/", "streamUrl": "https://fm939.wnyc.org/wnycfm",
  "category": "news", "language": "en", "termsChecked": true }
```

plus `licenceName` and `licenceUrl` for a station that broadcasts under a licence that
asks to be credited (the room then names the station and links the licence).
`termsChecked` is the operator's confirmation that the station's terms allow this; it is
what makes `terms_checked_at` and lets the station switch on.

```sh
# preview, then apply (from a checkout pointed at the database, or inside the image)
bun run attach:radio-station -- --file=stations.json --operator=<your Oxy account id>
bun run attach:radio-station -- --file=stations.json --operator=<id> --apply [--only=gothamist.com]

# in production, as a one-off task of the image that is live (it carries the LiveKit and
# database settings); the list is read from a presigned URL, so it never touches the repo:
COMMAND_JSON='["bun","packages/backend/dist/src/scripts/attachRadioStation.js","--url=<presigned https URL>","--operator=<id>","--apply"]' \
  bash .github/scripts/run-one-shot-ecs-task.sh
```

`--clear-admin-disable` switches on a station an admin disabled (refused without it).

## Category and language on every room

`POST /api/rooms` takes `category` (one of `ROOM_CATEGORIES`) and `language` (a
primary subtag). Left out, the language is the host profile's primary language and
the category the host's latest categorised room. `GET /api/rooms` filters with
`?category=` and `?language=`, and `?sort=trending&preferLanguage=es` ranks a room in
that language 1.5 times higher (`LANGUAGE_MATCH_BOOST`) without hiding the others.
