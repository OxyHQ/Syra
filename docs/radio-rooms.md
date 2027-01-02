# Radio rooms

An official radio station's stream, played in a Live Room. Syra does not make the
broadcast: it plays the station's own stream, says whose it is, links to the
station's site and takes the room down when asked.

## How the audio travels

There is no new audio path. A radio room starts the same **LiveKit URL ingress** a
host's "add a stream" uses (`applyUrlIngressToRoom`, `routes/rooms.routes.ts`),
after the same SSRF-guarded probe (`validatePlayableAudioUrl`): LiveKit
(`livekit.oxy.so`) pulls the station's URL and re-publishes it into the room.
**Listeners hear the audio from LiveKit, not from the station's server**, so the
station sees one connection from LiveKit instead of one per listener, and a
listener's address never reaches it. The room is a `broadcast` hosted as the
profile the station is attached to, is never recorded, and is capped at 500
listeners (`RADIO_ROOM_MAX_PARTICIPANTS`).

## Data

- `radio_stations` — one per profile (`profile_oxy_user_id`, an imported profile is
  an Oxy account of type `federated`): name, official site, stream URL, `category`,
  `language`, `enabled`, `terms_checked_at`, `admin_disabled_at`, and
  `claimed_by_oxy_user_id` (the real owner once an admin records the claim).
  `enabled` needs `terms_checked_at` and no admin disable, in the database too
  (`radio_stations_enabled_needs_terms_check`).
- `radio_removal_requests` — "Retirar" requests, read by the admin queue.
- `rooms.radio_station_id`, `rooms.category`, `rooms.language` — a room carries its
  station, what it is about and the language spoken. The public room shows
  `radio: { id, stationName, officialSiteUrl }` and never the stream URL.

## Who can do what (`/api/radio-stations`)

| Who | What |
| --- | --- |
| Anyone (signed in or not) | `POST /:id/removal-requests` `{ reason, contact? }`: queues a request. It never takes anything down by itself. |
| The claimed owner | `PATCH /:id/owner` `{ enabled }`, `DELETE /:id/owner`, `GET /mine`. Cannot enable a station an admin disabled. |
| `compliance.review` holders | `POST/GET /admin/stations`, `PATCH /admin/stations/:id`, `POST /admin/stations/:id/enable`, `/disable` (instant, and the owner cannot undo it), `DELETE /admin/stations/:id`, `GET /admin/removal-requests`, `POST /admin/removal-requests/:id/resolve` `{ resolution: "disabled" \| "dismissed" }`. |

Attaching a station leaves it **off**. Nothing attaches or enables a station by
itself: there is no seed, migration or default.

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

## A stream that drops

LiveKit's `ingress_ended` webhook (`routes/livekitWebhook.routes.ts`) restarts the
stream once. A second drop within two minutes, a station switched off meanwhile or
a failed restart ends the room; the station stays enabled and one `enable` call puts
it back. The webhook must be registered in LiveKit (`https://api.syra.fm/livekit/webhook`),
the same step the podcast queue's auto-advance needs.

## Category and language on every room

`POST /api/rooms` takes `category` (one of `ROOM_CATEGORIES`) and `language` (a
primary subtag). Left out, the language is the host profile's primary language and
the category the host's latest categorised room. `GET /api/rooms` filters with
`?category=` and `?language=`, and `?sort=trending&preferLanguage=es` ranks a room in
that language 1.5 times higher (`LANGUAGE_MATCH_BOOST`) without hiding the others.
