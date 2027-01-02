/**
 * `radio_stations` — row access and response shapes for radio rooms.
 *
 * A radio station is an admin-attached config that turns into a Live Room playing
 * the station's own stream through the existing LiveKit URL ingress
 * (`services/radioStations/radioRooms.ts`). Two views of a station exist and
 * nothing else does:
 *
 *  - {@link PublicRadio}, on a room: the station's name and its official site,
 *    which is all a listener needs to see who is broadcasting;
 *  - {@link AdminRadioStation}, for the admin and the claimed owner: the whole
 *    config including the stream URL.
 *
 * Both are rebuilt key by key, so a column added later ships nowhere until it is
 * listed here.
 */

import { and, asc, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { getDb, type DbOrTransaction } from '../postgres';
import { RADIO_PLAYBACK_MODES, radioStations, rooms } from '../schema/rooms';
import type { RoomCategory } from './types';

export type RadioStationRow = typeof radioStations.$inferSelect;

// ── Response shapes ───────────────────────────────────────────────────────

/**
 * How a station's audio reaches a listener.
 *  - `direct`: the listener's app plays the station's own `https:` stream. Nothing
 *    passes through Syra or LiveKit, so it is not proxied, recorded, re-encoded or
 *    cached, and no sign-in is needed.
 *  - `relay`: a stream a browser cannot play itself (`http:` on an `https:` page, a
 *    broken TLS chain): Syra's HTTPS stream endpoint passes its bytes through,
 *    unchanged, for a registered, enabled station only. Clients treat it as `direct`.
 *  - `ingress`: an `http:`-only stream LiveKit pulls into the room (a signed-in or
 *    anonymous listener joins it). LiveKit cannot take ICY metadata (`icy-metaint`).
 * A station's own `playback` wins; otherwise the URL decides: https direct, http ingress.
 */
export type RadioPlayback = (typeof RADIO_PLAYBACK_MODES)[number];

export function radioPlaybackMode(
  station: Pick<RadioStationRow, 'streamUrl' | 'playback'>,
): RadioPlayback {
  if (station.playback) return station.playback;
  return new URL(station.streamUrl).protocol === 'https:' ? 'direct' : 'ingress';
}

/** The HTTPS endpoint a `relay` station is played from. */
export function radioRelayUrl(stationId: string): string {
  const origin = (process.env.STREAM_KEY_BASE_URL || 'https://api.syra.fm').replace(/\/+$/, '');
  return `${origin}/api/radio-stations/${stationId}/stream`;
}

/** What a room says about the radio it broadcasts. */
export interface PublicRadio {
  id: string;
  stationName: string;
  officialSiteUrl: string;
  /** `direct`: the app plays `streamUrl`. `ingress`: join the room on LiveKit. (A `relay` station reads as `direct`.) */
  playback: 'direct' | 'ingress';
  /**
   * For `direct` playback: the URL the listener's app plays, the station's own
   * stream or, for a `relay` station, Syra's HTTPS stream endpoint. An `ingress`
   * station's URL stays private, as a room's stream URL always was.
   */
  streamUrl?: string;
  /** The licence the station broadcasts under, when it asks to be credited. */
  licence?: { name: string; url: string };
}

function playbackFields(station: RadioStationRow): Pick<PublicRadio, 'playback' | 'streamUrl'> {
  switch (radioPlaybackMode(station)) {
    case 'direct':
      return { playback: 'direct', streamUrl: station.streamUrl };
    case 'relay':
      return { playback: 'direct', streamUrl: radioRelayUrl(station.id) };
    default:
      return { playback: 'ingress' };
  }
}

export function toPublicRadio(station: RadioStationRow): PublicRadio {
  return {
    id: station.id,
    stationName: station.stationName,
    officialSiteUrl: station.officialSiteUrl,
    ...playbackFields(station),
    ...(station.licenceName && station.licenceUrl
      ? { licence: { name: station.licenceName, url: station.licenceUrl } }
      : {}),
  };
}

/** A station's whole config, for an admin or its claimed owner. */
export interface AdminRadioStation extends PublicRadio {
  profileOxyUserId: string;
  claimedByOxyUserId: string | null;
  streamUrl: string;
  playbackMode: RadioPlayback;
  licenceName: string | null;
  licenceUrl: string | null;
  category: RoomCategory | null;
  language: string | null;
  enabled: boolean;
  termsCheckedAt: Date | null;
  adminDisabledAt: Date | null;
  lastErrorAt: Date | null;
  failureCount: number;
  retryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toAdminRadioStation(station: RadioStationRow): AdminRadioStation {
  return {
    ...toPublicRadio(station),
    profileOxyUserId: station.profileOxyUserId,
    claimedByOxyUserId: station.claimedByOxyUserId,
    streamUrl: station.streamUrl,
    playbackMode: radioPlaybackMode(station),
    licenceName: station.licenceName,
    licenceUrl: station.licenceUrl,
    category: station.category,
    language: station.language,
    enabled: station.enabled,
    termsCheckedAt: station.termsCheckedAt,
    adminDisabledAt: station.adminDisabledAt,
    lastErrorAt: station.lastErrorAt,
    failureCount: station.failureCount,
    retryAt: station.retryAt,
    createdAt: station.createdAt,
    updatedAt: station.updatedAt,
  };
}

// ── Stations ──────────────────────────────────────────────────────────────

export async function findRadioStationById(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow | undefined> {
  const [station] = await db.select().from(radioStations).where(eq(radioStations.id, id)).limit(1);
  return station;
}

export async function findRadioStationByProfile(
  profileOxyUserId: string,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow | undefined> {
  const [station] = await db
    .select()
    .from(radioStations)
    .where(eq(radioStations.profileOxyUserId, profileOxyUserId))
    .limit(1);
  return station;
}

/** The stations a listing of rooms names, by id — one read for the whole page. */
export async function findRadioStationsByIds(
  ids: readonly string[],
  db: DbOrTransaction = getDb(),
): Promise<Map<string, RadioStationRow>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const found = await db.select().from(radioStations).where(inArray(radioStations.id, unique));
  return new Map(found.map((station) => [station.id, station]));
}

export async function listRadioStations(
  limit: number,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow[]> {
  return db.select().from(radioStations).orderBy(desc(radioStations.createdAt)).limit(limit);
}

export async function findRadioStationsClaimedBy(
  oxyUserId: string,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow[]> {
  return db
    .select()
    .from(radioStations)
    .where(eq(radioStations.claimedByOxyUserId, oxyUserId))
    .orderBy(asc(radioStations.stationName));
}

export interface InsertRadioStationInput {
  readonly profileOxyUserId: string;
  readonly claimedByOxyUserId?: string | null;
  readonly stationName: string;
  readonly officialSiteUrl: string;
  readonly streamUrl: string;
  readonly playback?: RadioPlayback | null;
  readonly licenceName?: string | null;
  readonly licenceUrl?: string | null;
  readonly category?: RoomCategory | null;
  readonly language?: string | null;
  readonly termsCheckedAt?: Date | null;
  readonly createdByOxyUserId: string;
}

/**
 * A new station, always OFF: `enabled` is not an input, because nothing is
 * enabled at the moment it is attached. `undefined` when the profile already has
 * one (the unique index), so a double submit is a 409 and not a 500.
 */
export async function insertRadioStation(
  input: InsertRadioStationInput,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow | undefined> {
  const [station] = await db
    .insert(radioStations)
    .values({
      profileOxyUserId: input.profileOxyUserId,
      claimedByOxyUserId: input.claimedByOxyUserId ?? null,
      stationName: input.stationName,
      officialSiteUrl: input.officialSiteUrl,
      streamUrl: input.streamUrl,
      playback: input.playback ?? null,
      licenceName: input.licenceName ?? null,
      licenceUrl: input.licenceUrl ?? null,
      category: input.category ?? null,
      language: input.language ?? null,
      termsCheckedAt: input.termsCheckedAt ?? null,
      createdByOxyUserId: input.createdByOxyUserId,
    })
    .onConflictDoNothing({ target: radioStations.profileOxyUserId })
    .returning();
  return station;
}

/** What an update may change. `undefined` leaves alone; `null` clears. */
export type UpdateRadioStationInput = Partial<{
  claimedByOxyUserId: string | null;
  stationName: string;
  officialSiteUrl: string;
  streamUrl: string;
  playback: RadioPlayback | null;
  licenceName: string | null;
  licenceUrl: string | null;
  category: RoomCategory | null;
  language: string | null;
  enabled: boolean;
  termsCheckedAt: Date | null;
  adminDisabledAt: Date | null;
  lastErrorAt: Date | null;
  failureCount: number;
  retryAt: Date | null;
}>;

export async function updateRadioStation(
  id: string,
  input: UpdateRadioStationInput,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow | undefined> {
  const [station] = await db
    .update(radioStations)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(radioStations.id, id))
    .returning();
  return station;
}

export async function deleteRadioStation(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<boolean> {
  const deleted = await db
    .delete(radioStations)
    .where(eq(radioStations.id, id))
    .returning({ id: radioStations.id });
  return deleted.length > 0;
}

/** The ids of a station's rooms that are live now — at most one, but never assumed. */
export async function findLiveRoomIdsForStation(
  stationId: string,
  db: DbOrTransaction = getDb(),
): Promise<string[]> {
  const found = await db
    .select({ id: rooms.id })
    .from(rooms)
    .where(and(eq(rooms.radioStationId, stationId), eq(rooms.status, 'live')));
  return found.map((room) => room.id);
}

/** Every station that should be on air: switched on and not disabled by an admin. */
export async function listEnabledRadioStations(
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow[]> {
  return db
    .select()
    .from(radioStations)
    .where(and(eq(radioStations.enabled, true), isNull(radioStations.adminDisabledAt)))
    .orderBy(asc(radioStations.createdAt));
}

/**
 * Take the right to restart a station, atomically: the one caller whose update
 * matches wins, so N API instances restart a station once. The claim counts a
 * restart (`failure_count + 1`) and puts the next allowed one `nextDelayMs` away,
 * which is the backoff; a station seen healthy resets both
 * ({@link markRadioStationHealthy}). `undefined` when another instance holds it or
 * the backoff has not run out.
 */
export async function claimRadioStationRestart(
  id: string,
  nextDelayMs: (failureCount: number) => number,
  now: Date,
  db: DbOrTransaction = getDb(),
): Promise<RadioStationRow | undefined> {
  const current = await findRadioStationById(id, db);
  if (!current) return undefined;
  const nextCount = current.failureCount + 1;
  const [claimed] = await db
    .update(radioStations)
    .set({
      failureCount: nextCount,
      retryAt: new Date(now.getTime() + nextDelayMs(nextCount)),
      updatedAt: now,
    })
    .where(
      and(
        eq(radioStations.id, id),
        eq(radioStations.failureCount, current.failureCount),
        or(isNull(radioStations.retryAt), lte(radioStations.retryAt, now)),
      ),
    )
    .returning();
  return claimed;
}

/** The station was seen playing: the backoff starts over. */
export async function markRadioStationHealthy(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(radioStations)
    .set({ failureCount: 0, retryAt: null })
    .where(and(eq(radioStations.id, id), sql`${radioStations.failureCount} > 0`));
}
