/**
 * `radio_stations` and `radio_removal_requests` — row access and response shapes
 * for radio rooms.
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

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { getDb, type DbOrTransaction } from '../postgres';
import { radioRemovalRequests, radioStations, rooms } from '../schema/rooms';
import type { RoomCategory } from './types';

export type RadioStationRow = typeof radioStations.$inferSelect;
export type RadioRemovalRequestRow = typeof radioRemovalRequests.$inferSelect;
export type RadioRemovalStatus = RadioRemovalRequestRow['status'];

// ── Response shapes ───────────────────────────────────────────────────────

/** What a room says about the radio it broadcasts. */
export interface PublicRadio {
  id: string;
  stationName: string;
  officialSiteUrl: string;
}

export function toPublicRadio(station: RadioStationRow): PublicRadio {
  return {
    id: station.id,
    stationName: station.stationName,
    officialSiteUrl: station.officialSiteUrl,
  };
}

/** A station's whole config, for an admin or its claimed owner. */
export interface AdminRadioStation extends PublicRadio {
  profileOxyUserId: string;
  claimedByOxyUserId: string | null;
  streamUrl: string;
  category: RoomCategory | null;
  language: string | null;
  enabled: boolean;
  termsCheckedAt: Date | null;
  adminDisabledAt: Date | null;
  lastErrorAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toAdminRadioStation(station: RadioStationRow): AdminRadioStation {
  return {
    ...toPublicRadio(station),
    profileOxyUserId: station.profileOxyUserId,
    claimedByOxyUserId: station.claimedByOxyUserId,
    streamUrl: station.streamUrl,
    category: station.category,
    language: station.language,
    enabled: station.enabled,
    termsCheckedAt: station.termsCheckedAt,
    adminDisabledAt: station.adminDisabledAt,
    lastErrorAt: station.lastErrorAt,
    createdAt: station.createdAt,
    updatedAt: station.updatedAt,
  };
}

/** A removal request, as the admin queue reads it. */
export interface PublicRemovalRequest {
  id: string;
  stationId: string;
  requesterOxyUserId: string | null;
  contact: string | null;
  reason: string;
  status: RadioRemovalStatus;
  resolvedByOxyUserId: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
}

export function toPublicRemovalRequest(request: RadioRemovalRequestRow): PublicRemovalRequest {
  return {
    id: request.id,
    stationId: request.stationId,
    requesterOxyUserId: request.requesterOxyUserId,
    contact: request.contact,
    reason: request.reason,
    status: request.status,
    resolvedByOxyUserId: request.resolvedByOxyUserId,
    resolvedAt: request.resolvedAt,
    createdAt: request.createdAt,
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
  category: RoomCategory | null;
  language: string | null;
  enabled: boolean;
  termsCheckedAt: Date | null;
  adminDisabledAt: Date | null;
  lastErrorAt: Date | null;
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

// ── Removal requests ──────────────────────────────────────────────────────

export interface InsertRemovalRequestInput {
  readonly stationId: string;
  readonly requesterOxyUserId?: string | null;
  readonly contact?: string | null;
  readonly reason: string;
}

export async function insertRemovalRequest(
  input: InsertRemovalRequestInput,
  db: DbOrTransaction = getDb(),
): Promise<RadioRemovalRequestRow> {
  const [request] = await db
    .insert(radioRemovalRequests)
    .values({
      stationId: input.stationId,
      requesterOxyUserId: input.requesterOxyUserId ?? null,
      contact: input.contact ?? null,
      reason: input.reason,
    })
    .returning();
  return request;
}

/** How many open requests one station already holds — the route caps a flood with it. */
export async function countOpenRemovalRequests(
  stationId: string,
  db: DbOrTransaction = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(radioRemovalRequests)
    .where(
      and(eq(radioRemovalRequests.stationId, stationId), eq(radioRemovalRequests.status, 'open')),
    );
  return row?.count ?? 0;
}

export async function listRemovalRequests(
  status: RadioRemovalStatus,
  limit: number,
  db: DbOrTransaction = getDb(),
): Promise<RadioRemovalRequestRow[]> {
  return db
    .select()
    .from(radioRemovalRequests)
    .where(eq(radioRemovalRequests.status, status))
    .orderBy(asc(radioRemovalRequests.createdAt))
    .limit(limit);
}

export async function findRemovalRequestById(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<RadioRemovalRequestRow | undefined> {
  const [request] = await db
    .select()
    .from(radioRemovalRequests)
    .where(eq(radioRemovalRequests.id, id))
    .limit(1);
  return request;
}

/** Resolves an OPEN request; `undefined` when it is gone or was already resolved. */
export async function resolveRemovalRequest(
  id: string,
  status: Exclude<RadioRemovalStatus, 'open'>,
  resolvedByOxyUserId: string,
  db: DbOrTransaction = getDb(),
): Promise<RadioRemovalRequestRow | undefined> {
  const [request] = await db
    .update(radioRemovalRequests)
    .set({ status, resolvedByOxyUserId, resolvedAt: new Date() })
    .where(and(eq(radioRemovalRequests.id, id), eq(radioRemovalRequests.status, 'open')))
    .returning();
  return request;
}
