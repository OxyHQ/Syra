/**
 * `rooms` and `room_media_queue_items` — row access for the live vertical.
 *
 * ## Four columns this module refuses to hand out by accident
 *
 * `rtmpStreamKey`, `rtmpUrl`, `activeStreamUrl` and `activeIngressId` are
 * registered in `PROTECTED_COLUMNS_BY_TABLE`, so {@link ROOM_PUBLIC_COLUMNS} —
 * built by `publicColumns(rooms, …)` — omits them at the TYPE level: a
 * serializer that reaches for one fails `tsc` rather than shipping a live RTMP
 * PUBLISHING key. Two paths legitimately need them — the room manager's own view,
 * and the ingress teardown paths that must read the id they are deleting — and
 * both go through {@link findRoomById}, which is the ONE read in this module
 * that returns them. Everything client-facing uses {@link findPublicRoomById} or
 * {@link listRooms}, both of which project {@link ROOM_PUBLIC_COLUMNS}.
 *
 * ## `undefined` leaves alone; `null` clears
 *
 * Stopping a stream clears nine fields. Drizzle's `buildUpdateSet` DROPS an
 * `undefined`-valued key, so assigning `undefined` to them is a stop that stops
 * nothing — the stale RTMP key, the stale ingress id and the stale "now
 * playing" card all survive.
 * {@link CLEARED_STREAM_FIELDS} is therefore an explicit all-`null` object
 * rather than a loop over the same field names, and {@link stopRoomStreamFields}
 * is the single place the teardown paths go through.
 *
 * ## The queue is a table, so the queue write is a transaction
 *
 * `Room.podcastQueue[]` is `room_media_queue_items`. Replacing a queue is a
 * DELETE plus an INSERT, and the stream paths only persist the remainder once
 * the ingress actually started — so {@link replaceRoomStreamAndQueue} takes both
 * halves and writes them in ONE transaction, so a failed start leaves the
 * persisted queue untouched.
 */

import {
  and,
  arrayOverlaps,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { descNullsLast } from '../catalog/containers';
import { publicColumns } from '@oxy.so/db/assert';
import { getDb, type DbOrTransaction } from '../postgres';
import { PROTECTED_COLUMNS_BY_TABLE } from '../schema/protectedColumns';
import { ROOM_CATEGORIES, roomMediaQueueItems, rooms } from '../schema/rooms';
import {
  type BroadcastKind,
  type OwnerType,
  type RoomCategory,
  RoomStatus,
  type RoomType,
  type SpeakerPermission,
  type MediaQueueItem,
} from './types';

/** Every `rooms` column a client-facing path may see. */
export const ROOM_PUBLIC_COLUMNS = publicColumns(rooms, PROTECTED_COLUMNS_BY_TABLE);

/** A room as a client-facing path sees it — the four credentials absent. */
export type RoomRow = {
  -readonly [K in keyof typeof ROOM_PUBLIC_COLUMNS]: (typeof rooms.$inferSelect)[K];
};

/**
 * The four credential columns, named explicitly.
 *
 * `findImplicitWholeRowReads` REFUSES a bare `db.select().from(rooms)` — that is
 * the second, independent guard `PROTECTED_COLUMNS_BY_TABLE` buys, and it fired
 * on the first draft of this module. A read that legitimately needs a protected
 * column has to name it, which is the point: the two reads below are then the
 * only places in the codebase where these four appear, and `grep` finds them.
 */
const ROOM_CREDENTIAL_COLUMNS = {
  activeIngressId: rooms.activeIngressId,
  activeStreamUrl: rooms.activeStreamUrl,
  rtmpUrl: rooms.rtmpUrl,
  rtmpStreamKey: rooms.rtmpStreamKey,
} as const;

/** Every column, public and protected — the manager/teardown projection. */
const ROOM_ALL_COLUMNS = { ...ROOM_PUBLIC_COLUMNS, ...ROOM_CREDENTIAL_COLUMNS } as const;

/**
 * A room INCLUDING its internal stream credentials.
 *
 * Held only by a manager-scoped read or an ingress teardown path. Never returned
 * to a client without going through `stripInternalStreamFields`.
 */
export type RoomWithCredentials = typeof rooms.$inferSelect;

/** One queued media item, with the columns the queue actually carries. */
export type RoomMediaQueueRow = typeof roomMediaQueueItems.$inferSelect;

/** The room fields `canManageRoom` needs — nothing more. */
export type RoomOwnershipFields = Pick<RoomRow, 'host' | 'ownerType' | 'houseId'>;

// ── Reads ─────────────────────────────────────────────────────────────────

/**
 * One room by id, credentials INCLUDED.
 *
 * The stream routes all need `activeIngressId` (to delete the ingress they are
 * replacing) and the manager view needs all four, so this is the read the write
 * paths use. Client-facing readers use {@link findPublicRoomById}.
 */
export async function findRoomById(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials | undefined> {
  const [room] = await db.select(ROOM_ALL_COLUMNS).from(rooms).where(eq(rooms.id, id)).limit(1);
  return room;
}

/** One room by id with the four credentials withheld. */
export async function findPublicRoomById(
  id: string,
  db: DbOrTransaction = getDb(),
): Promise<RoomRow | undefined> {
  const [room] = await db.select(ROOM_PUBLIC_COLUMNS).from(rooms).where(eq(rooms.id, id)).limit(1);
  return room;
}

/** `Room.findOne({ activeIngressId })` — the LiveKit webhook's only lookup. */
export async function findRoomByIngressId(
  ingressId: string,
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials | undefined> {
  const [room] = await db
    .select(ROOM_ALL_COLUMNS)
    .from(rooms)
    .where(eq(rooms.activeIngressId, ingressId))
    .limit(1);
  return room;
}

export interface ListRoomsOptions {
  readonly status?: RoomStatus;
  readonly host?: string;
  readonly type?: RoomType;
  readonly ownerType?: OwnerType;
  readonly houseId?: string;
  /** House ids whose rooms this caller may not see. */
  readonly excludeHouseIds?: readonly string[];
  /**
   * Only rooms one of these people hosts or speaks in (`?following=true`: the
   * people the caller follows). An empty list matches no room.
   */
  readonly hostOrSpeakerIn?: readonly string[];
  /** Only rooms of this category (`?category=`). */
  readonly category?: RoomCategory;
  /** Only rooms in this language (`?language=`). */
  readonly language?: string;
  /**
   * The viewer's language (`?preferLanguage=`): a room in it ranks
   * {@link LANGUAGE_MATCH_BOOST} times higher in the `trending` order. It only
   * re-ranks, it never filters, and the paged `created` order ignores it.
   */
  readonly preferLanguage?: string;
  /**
   * `created` (the default): newest first, by `created_at`, the order the cursor
   * pages through. `started`: the most recently started first. `trending`:
   * {@link roomTrendingScore}, highest first. The two ranked orders are not
   * paged: the route ignores the cursor with them.
   */
  readonly order?: RoomListingOrder;
  readonly cursor?: string;
  readonly limit: number;
}

/** How a room listing is ordered (`?sort=`). */
export type RoomListingOrder = 'created' | 'started' | 'trending';

/** `?sort=` as the listing reads it: `trending` or `started`, anything else the default. */
export function parseRoomListingOrder(value: unknown): RoomListingOrder {
  return value === 'trending' || value === 'started' ? value : 'created';
}

/**
 * The trending rank of a live room, from what the room already stores: its
 * listeners (`participants`), its speakers (each worth two listeners: a room
 * with people talking is a room worth joining) and how long it has run. The
 * people count is divided by the room's age in hours plus two, to the power
 * 1.5, so a room that is filling up now outranks one that filled up hours ago
 * and an empty new room outranks an empty old one.
 *
 * Moderation is the listing's own `archived = false`: a room restricted as spam
 * or NSFW is archived (`setRoomArchived`), and no listing returns it.
 */
export function roomTrendingScore(preferLanguage?: string): SQL {
  const base = sql`(
    (cardinality(${rooms.participants}) + 2 * cardinality(${rooms.speakers}) + 1)
    / power(
      greatest(extract(epoch from (now() - coalesce(${rooms.startedAt}, ${rooms.createdAt}))), 0) / 3600.0 + 2,
      1.5
    )
  )`;
  if (preferLanguage === undefined) return base;
  return sql`(${base} * case when ${rooms.language} = ${preferLanguage} then ${LANGUAGE_MATCH_BOOST} else 1.0 end)`;
}

/**
 * How much a room in the viewer's own language outranks an otherwise equal one.
 * A nudge, not a wall: a much busier room in another language still ranks first.
 */
export const LANGUAGE_MATCH_BOOST = 1.5;

/**
 * The primary language subtag of a BCP-47 tag (`es-MX` → `es`), lowercased, or
 * `undefined` when the value is not one (`rooms_language_check`'s shape).
 */
export function parseLanguageCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

/** `?category=` / a body field, or `undefined` when it is not one of {@link ROOM_CATEGORIES}. */
export function parseRoomCategory(value: unknown): RoomCategory | undefined {
  return typeof value === 'string' && (ROOM_CATEGORIES as readonly string[]).includes(value)
    ? (value as RoomCategory)
    : undefined;
}

/**
 * The room listing — both the global one and the per-house one, which differ
 * only in whether `houseId` is set.
 *
 * `archived = false` is unconditional, matching the `WHERE` clause of all five
 * listing indexes. Absent a status filter the default is the live/scheduled
 * pair, never `ended`.
 */
export async function listRooms(
  options: ListRoomsOptions,
  db: DbOrTransaction = getDb(),
): Promise<RoomRow[]> {
  const conditions: SQL[] = [eq(rooms.archived, false)];

  conditions.push(
    options.status !== undefined
      ? eq(rooms.status, options.status)
      : inArray(rooms.status, [RoomStatus.LIVE, RoomStatus.SCHEDULED]),
  );

  if (options.host !== undefined) conditions.push(eq(rooms.host, options.host));
  if (options.type !== undefined) conditions.push(eq(rooms.type, options.type));
  if (options.ownerType !== undefined) conditions.push(eq(rooms.ownerType, options.ownerType));
  if (options.houseId !== undefined) conditions.push(eq(rooms.houseId, options.houseId));
  if (options.category !== undefined) conditions.push(eq(rooms.category, options.category));
  if (options.language !== undefined) conditions.push(eq(rooms.language, options.language));

  if (options.excludeHouseIds !== undefined && options.excludeHouseIds.length > 0) {
    /**
     * A profile-owned room has `house_id = null`, and `null NOT IN (…)` is NULL
     * — not true — so a bare `notInArray` would DROP every profile-owned room
     * from the listing the moment any house became restricted. A room with no
     * house must stay listed, and the `isNull` arm is what keeps it.
     */
    conditions.push(
      or(isNull(rooms.houseId), notInArray(rooms.houseId, [...options.excludeHouseIds])) as SQL,
    );
  }

  if (options.hostOrSpeakerIn !== undefined) {
    const people = [...options.hostOrSpeakerIn];
    if (people.length === 0) return [];
    conditions.push(or(inArray(rooms.host, people), arrayOverlaps(rooms.speakers, people)) as SQL);
  }

  const order = options.order ?? 'created';
  if (options.cursor !== undefined && order === 'created') {
    conditions.push(sql`${rooms.id} < ${options.cursor}`);
  }

  const query = db
    .select(ROOM_PUBLIC_COLUMNS)
    .from(rooms)
    .where(and(...conditions));
  if (order === 'trending') {
    return query
      .orderBy(desc(roomTrendingScore(options.preferLanguage)), descNullsLast(rooms.createdAt))
      .limit(options.limit);
  }
  if (order === 'started') {
    return query
      .orderBy(descNullsLast(rooms.startedAt), descNullsLast(rooms.createdAt))
      .limit(options.limit);
  }
  return query.orderBy(descNullsLast(rooms.createdAt)).limit(options.limit);
}

/** The category of the host's latest categorised room — their own habit, a room default. */
export async function findLatestCategoryForHost(
  host: string,
  db: DbOrTransaction = getDb(),
): Promise<RoomCategory | undefined> {
  const [row] = await db
    .select({ category: rooms.category })
    .from(rooms)
    .where(and(eq(rooms.host, host), eq(rooms.archived, false), sql`${rooms.category} is not null`))
    .orderBy(descNullsLast(rooms.createdAt))
    .limit(1);
  return row?.category ?? undefined;
}

/** The minimal live-room shape the live-badge feed needs. */
export interface LiveRoomBroadcasters {
  readonly id: string;
  readonly host: string;
  readonly speakers: string[];
}

/**
 * Every currently-live room's broadcasters, for the live-badge feed.
 *
 * `archived = false` is carried DELIBERATELY. Two reasons, and the second is the
 * load-bearing one:
 *
 *  1. `rooms_status_created_at_idx` is partial on `archived = false`, so a query
 *     without the predicate cannot use it and sequential-scans `rooms` on every
 *     request.
 *  2. `archived` is the MODERATION restriction lever for a room — per
 *     `moderation/enforcement-service.ts`, "the only lever a room has that does
 *     not end a live session out from under the people in it" — so an archived
 *     room is routinely `status = 'live'` at the same time. Without the
 *     predicate, a room a moderator had restricted would still get a live
 *     badge.
 */
export async function findLiveRoomBroadcasters(
  db: DbOrTransaction = getDb(),
): Promise<LiveRoomBroadcasters[]> {
  return db
    .select({ id: rooms.id, host: rooms.host, speakers: rooms.speakers })
    .from(rooms)
    .where(and(eq(rooms.status, RoomStatus.LIVE), eq(rooms.archived, false)));
}

/** A room's queued media items, in queue order. */
export async function findRoomQueue(
  roomId: string,
  db: DbOrTransaction = getDb(),
): Promise<MediaQueueItem[]> {
  const rows = await db
    .select({
      kind: roomMediaQueueItems.kind,
      syraPodcastId: roomMediaQueueItems.syraPodcastId,
      episodeId: roomMediaQueueItems.episodeId,
      trackId: roomMediaQueueItems.trackId,
    })
    .from(roomMediaQueueItems)
    .where(eq(roomMediaQueueItems.roomId, roomId))
    .orderBy(asc(roomMediaQueueItems.position));

  return rows.map(toMediaQueueItem);
}

/** Queues for many rooms at once, grouped by room id and each in queue order. */
export async function findQueuesByRoomIds(
  roomIds: readonly string[],
  db: DbOrTransaction = getDb(),
): Promise<Map<string, MediaQueueItem[]>> {
  const grouped = new Map<string, MediaQueueItem[]>();
  if (roomIds.length === 0) return grouped;

  const rows = await db
    .select({
      roomId: roomMediaQueueItems.roomId,
      kind: roomMediaQueueItems.kind,
      syraPodcastId: roomMediaQueueItems.syraPodcastId,
      episodeId: roomMediaQueueItems.episodeId,
      trackId: roomMediaQueueItems.trackId,
    })
    .from(roomMediaQueueItems)
    .where(inArray(roomMediaQueueItems.roomId, [...roomIds]))
    .orderBy(asc(roomMediaQueueItems.position));

  for (const row of rows) {
    const item = toMediaQueueItem(row);
    const existing = grouped.get(row.roomId);
    if (existing) existing.push(item);
    else grouped.set(row.roomId, [item]);
  }
  return grouped;
}

/**
 * A queue ROW back to the {@link MediaQueueItem} shape.
 *
 * The columns are nullable and the interface's fields are optional, so each null
 * is dropped rather than carried through as an explicit `undefined` — otherwise
 * a `'track'` item would serialize with `episodeId: null` rather than omitting
 * the key.
 */
function toMediaQueueItem(row: {
  kind: string;
  syraPodcastId: string | null;
  episodeId: string | null;
  trackId: string | null;
}): MediaQueueItem {
  return {
    kind: row.kind as MediaQueueItem['kind'],
    ...(row.syraPodcastId === null ? {} : { syraPodcastId: row.syraPodcastId }),
    ...(row.episodeId === null ? {} : { episodeId: row.episodeId }),
    ...(row.trackId === null ? {} : { trackId: row.trackId }),
  };
}

// ── Writes ────────────────────────────────────────────────────────────────

export interface CreateRoomInput {
  readonly title: string;
  readonly description?: string | null;
  readonly host: string;
  readonly type: RoomType;
  readonly ownerType: OwnerType;
  readonly broadcastKind?: BroadcastKind | null;
  readonly houseId?: string | null;
  readonly status: RoomStatus;
  readonly participants: string[];
  readonly speakers: string[];
  readonly maxParticipants: number;
  readonly scheduledStart?: Date | null;
  readonly topic?: string | null;
  readonly tags: string[];
  readonly speakerPermission: SpeakerPermission;
  readonly recordingEnabled?: boolean;
  readonly seriesId?: string | null;
  readonly category?: RoomCategory | null;
  readonly language?: string | null;
  /** The radio station this room broadcasts (`radio_stations`); null for an ordinary room. */
  readonly radioStationId?: string | null;
}

export async function createRoom(
  input: CreateRoomInput,
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials> {
  const [room] = await db
    .insert(rooms)
    .values({
      title: input.title,
      description: input.description ?? null,
      host: input.host,
      type: input.type,
      ownerType: input.ownerType,
      broadcastKind: input.broadcastKind ?? null,
      houseId: input.houseId ?? null,
      status: input.status,
      participants: input.participants,
      speakers: input.speakers,
      maxParticipants: input.maxParticipants,
      scheduledStart: input.scheduledStart ?? null,
      topic: input.topic ?? null,
      tags: input.tags,
      speakerPermission: input.speakerPermission,
      recordingEnabled: input.recordingEnabled ?? true,
      seriesId: input.seriesId ?? null,
      category: input.category ?? null,
      language: input.language ?? null,
      radioStationId: input.radioStationId ?? null,
    })
    .returning(ROOM_ALL_COLUMNS);

  return room;
}

/**
 * Fields a room update may change. `undefined` leaves alone, `null` clears —
 * see this file's doc comment.
 */
export type UpdateRoomInput = Partial<{
  title: string;
  category: RoomCategory | null;
  language: string | null;
  status: RoomStatus;
  startedAt: Date | null;
  endedAt: Date | null;
  speakers: string[];
  speakerPermission: SpeakerPermission;
  participants: string[];
  statsPeakListeners: number;
  statsTotalJoined: number;
  archived: boolean;
  recordingEnabled: boolean;
  recordingEgressId: string | null;
  activeIngressId: string | null;
  activeStreamUrl: string | null;
  streamTitle: string | null;
  streamImage: string | null;
  /** The stream image as an Oxy file (ADR 0043). Setting `streamImage` alone clears it. */
  streamImageFileId: string | null;
  streamDescription: string | null;
  rtmpUrl: string | null;
  rtmpStreamKey: string | null;
  streamStartedAt: Date | null;
  streamDurationSec: number | null;
}>;

export async function updateRoom(
  id: string,
  input: UpdateRoomInput,
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials | undefined> {
  const [room] = await db
    .update(rooms)
    .set({
      ...input,
      // One stream image at a time: a URL (a stream's own thumbnail, a client's
      // link) replaces an uploaded file, and an uploaded file replaces the URL.
      ...(input.streamImage !== undefined && input.streamImageFileId === undefined
        ? { streamImageFileId: null }
        : {}),
      ...(input.streamImageFileId ? { streamImage: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(rooms.id, id))
    .returning(ROOM_ALL_COLUMNS);

  return room;
}

/**
 * Every stream field at once, all `null`.
 *
 * The nine fields `clearRoomStreamFields` used to assign `undefined` to, spelled
 * as an explicit object so a teardown actually tears down — see this file's doc
 * comment for why `undefined` here would be a silent no-op.
 *
 * The queue is the tenth field and lives in another table, so this object alone
 * is not a complete teardown. Nothing outside {@link stopRoomStreamFields} uses
 * it, and that is deliberate: going through the one function is what keeps the
 * row clear and the queue drain in a single transaction.
 */
export const CLEARED_STREAM_FIELDS: UpdateRoomInput = {
  activeIngressId: null,
  activeStreamUrl: null,
  streamTitle: null,
  streamImage: null,
  streamImageFileId: null,
  streamDescription: null,
  rtmpUrl: null,
  rtmpStreamKey: null,
  streamStartedAt: null,
  streamDurationSec: null,
};

/**
 * Clear every stream field AND drain the queue, in one transaction — the
 * persistence half of "stop the stream".
 *
 * `extra` folds in a caller's own same-row changes (the `/end` route's
 * `status`/`endedAt`, the `/stop` route's reset to `scheduled`) so a stop is one
 * UPDATE rather than two, and so a room can never be observed mid-teardown with
 * its status changed but its RTMP key still live.
 */
export async function stopRoomStreamFields(
  id: string,
  extra: UpdateRoomInput = {},
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials | undefined> {
  return db.transaction(async (tx) => {
    await tx.delete(roomMediaQueueItems).where(eq(roomMediaQueueItems.roomId, id));
    return updateRoom(id, { ...CLEARED_STREAM_FIELDS, ...extra }, tx);
  });
}

/**
 * Persist a started stream and the queue remainder ATOMICALLY.
 *
 * This is the shape the routes depend on: the remaining queue is staged in
 * memory and written only once the ingress has actually started, so a failed
 * start leaves the persisted queue untouched and the head available for a
 * retry. Two tables, therefore one transaction.
 */
export async function replaceRoomStreamAndQueue(
  id: string,
  streamFields: UpdateRoomInput,
  queue: readonly MediaQueueItem[],
  db: DbOrTransaction = getDb(),
): Promise<RoomWithCredentials | undefined> {
  return db.transaction(async (tx) => {
    await tx.delete(roomMediaQueueItems).where(eq(roomMediaQueueItems.roomId, id));

    if (queue.length > 0) {
      await tx.insert(roomMediaQueueItems).values(
        queue.map((item, position) => ({
          roomId: id,
          position,
          kind: item.kind,
          syraPodcastId: item.syraPodcastId ?? null,
          episodeId: item.episodeId ?? null,
          trackId: item.trackId ?? null,
        })),
      );
    }

    return updateRoom(id, streamFields, tx);
  });
}

/**
 * Add `userId` to `participants` and bump the stats, in one statement.
 *
 * The array mutations are done in SQL rather than read-modify-write because two
 * people joining the same room concurrently would otherwise each write back the
 * roster they read, losing one of the two — the socket path in particular runs
 * this on every connection. `array_append` under a `not (… = any(…))` guard
 * adds only if absent; `greatest` keeps the high-water mark.
 */
export async function addParticipant(
  roomId: string,
  userId: string,
  peakListeners: number,
  db: DbOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(rooms)
    .set({
      participants: sql`case when ${userId} = any(${rooms.participants}) then ${rooms.participants}
                             else array_append(${rooms.participants}, ${userId}) end`,
      statsTotalJoined: sql`case when ${userId} = any(${rooms.participants}) then ${rooms.statsTotalJoined}
                                 else ${rooms.statsTotalJoined} + 1 end`,
      statsPeakListeners: sql`greatest(${rooms.statsPeakListeners}, ${peakListeners})`,
      updatedAt: new Date(),
    })
    .where(eq(rooms.id, roomId));
}

/** Remove `userId` from `participants`. */
export async function removeParticipant(
  roomId: string,
  userId: string,
  db: DbOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(rooms)
    .set({
      participants: sql`array_remove(${rooms.participants}, ${userId})`,
      updatedAt: new Date(),
    })
    .where(eq(rooms.id, roomId));
}

/** Add `userId` to `speakers` if absent. */
export async function addSpeaker(
  roomId: string,
  userId: string,
  db: DbOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(rooms)
    .set({
      speakers: sql`case when ${userId} = any(${rooms.speakers}) then ${rooms.speakers}
                        else array_append(${rooms.speakers}, ${userId}) end`,
      updatedAt: new Date(),
    })
    .where(eq(rooms.id, roomId));
}

/** Remove `userId` from `speakers`. */
export async function removeSpeaker(
  roomId: string,
  userId: string,
  db: DbOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(rooms)
    .set({
      speakers: sql`array_remove(${rooms.speakers}, ${userId})`,
      updatedAt: new Date(),
    })
    .where(eq(rooms.id, roomId));
}

/** Set `archived`. Used by the moderation restrict/restore path. */
export async function setRoomArchived(
  id: string,
  archived: boolean,
  db: DbOrTransaction = getDb(),
): Promise<boolean> {
  const updated = await db
    .update(rooms)
    .set({ archived, updatedAt: new Date() })
    .where(eq(rooms.id, id))
    .returning({ id: rooms.id });

  return updated.length > 0;
}

/** Delete a room. Its queue goes with it (`ON DELETE CASCADE`). */
export async function deleteRoom(id: string, db: DbOrTransaction = getDb()): Promise<boolean> {
  const deleted = await db.delete(rooms).where(eq(rooms.id, id)).returning({ id: rooms.id });
  return deleted.length > 0;
}
