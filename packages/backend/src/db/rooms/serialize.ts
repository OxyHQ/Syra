/**
 * Response shapes for the rooms-and-live vertical.
 *
 * Two things about the wire shape are worth stating rather than leaving to be
 * discovered:
 *
 *  - **A row's id is `id`, never `_id`.** The `rooms`/`houses`/`series`/
 *    `recordings` primary key is literally named `id`, and `@syra/shared-types`'
 *    DTOs do not declare `_id` at all, so the contract has exactly one name for
 *    a row's id.
 *  - **There is no `topicId` in `PUBLIC_ROOM_FIELDS`.** No such column exists
 *    (`schema/rooms.ts` records why), and the entry would name a field no row
 *    can produce.
 *
 * Two shapes are not stored the way they are returned: `stats` is two flat
 * columns, and `podcastQueue` is a child table — both are rebuilt into their
 * nested form below, so no client sees the storage layout.
 */

import type { HouseMemberRow, HouseRow } from './houses';
import { isMember } from './houses';
import type { RoomRow, RoomWithCredentials } from './rooms';
import type { PublicRadio } from './radio';
import { HouseRooms, type MediaQueueItem } from './types';
import { spaceImageUrl } from '../../services/oxyFiles/spaceImages';

// ── rooms ─────────────────────────────────────────────────────────────────

/**
 * Room fields that are safe to return to a client.
 *
 * An allowlist, not a denylist: {@link stripInternalStreamFields} rebuilds the
 * response from these keys alone, so a column added to the schema later is
 * dropped from responses until it is listed here. That direction fails closed —
 * a new internal field can never ship to clients because nobody remembered to
 * exclude it.
 *
 * The four internal stream credentials are absent by construction, and now by a
 * second, independent mechanism as well: they are registered in
 * `PROTECTED_COLUMNS_BY_TABLE`, so {@link RoomRow} does not carry them at the
 * TYPE level and a bare `db.select().from(rooms)` is refused outright.
 */
export const PUBLIC_ROOM_FIELDS = [
  'id',
  'title',
  'description',
  'ownerType',
  'host',
  'houseId',
  'createdByAdmin',
  'type',
  'broadcastKind',
  'status',
  'scheduledStart',
  'startedAt',
  'endedAt',
  'speakerPermission',
  'participants',
  'speakers',
  'maxParticipants',
  'topic',
  'category',
  'language',
  'tags',
  'archived',
  'seriesId',
  'recordingEnabled',
  'recordingEgressId',
  'streamTitle',
  'streamImage',
  'streamImageFileId',
  'streamDescription',
  'streamStartedAt',
  'streamDurationSec',
  'createdAt',
  'updatedAt',
] as const;

type PublicRoomField = (typeof PUBLIC_ROOM_FIELDS)[number];

/** The public view of a room: the allowlist, plus the two rebuilt shapes. */
export interface PublicRoom extends Partial<Record<PublicRoomField, unknown>> {
  id: string;
  stats: { peakListeners: number; totalJoined: number };
  podcastQueue?: MediaQueueItem[];
  /** Present only on a radio broadcast: whose stream it is and where its own site is. */
  radio?: PublicRadio;
}

/**
 * Build the public view of a room, omitting the internal stream credentials.
 *
 * Reads each allowed field explicitly and returns a NEW object, rather than
 * DELETING the credential fields from its input: a delete is a silent no-op on
 * any input whose fields are not own properties (prototype getters, for one),
 * and then a live RTMP publishing key serializes straight to the client with no
 * error and no failing test.
 *
 * Accepts a row with or without credentials: the allowlist never names one, so
 * passing a {@link RoomWithCredentials} is safe and is what the manager-scoped
 * paths do when they need to strip before responding.
 */
export function stripInternalStreamFields(
  room: RoomRow | RoomWithCredentials,
  queue?: readonly MediaQueueItem[],
  radio?: PublicRadio,
): PublicRoom {
  const source = room as Partial<Record<PublicRoomField, unknown>>;
  const sanitized: Partial<Record<PublicRoomField, unknown>> = {};

  for (const field of PUBLIC_ROOM_FIELDS) {
    const value = source[field];
    if (value !== undefined) {
      sanitized[field] = value;
    }
  }

  // An uploaded stream image (an Oxy file) wins over a linked one.
  if (room.streamImageFileId) sanitized.streamImage = spaceImageUrl(room.streamImageFileId);

  return {
    ...sanitized,
    id: room.id,
    // `stats` was one subdocument and is two flat columns; rebuilt so the wire
    // shape is unchanged.
    stats: {
      peakListeners: room.statsPeakListeners,
      totalJoined: room.statsTotalJoined,
    },
    // Absent rather than `[]` when there is no queue — an empty array would be a
    // new value on the wire.
    ...(queue === undefined || queue.length === 0 ? {} : { podcastQueue: [...queue] }),
    ...(radio === undefined ? {} : { radio }),
  };
}

/**
 * The manager's view: every public field PLUS the four stream credentials.
 *
 * Only `GET /rooms/:id` reaches this, and only after `canManageRoom`. Written as
 * an explicit merge rather than returning the raw row so the credential set is
 * named in exactly one place and a reviewer can see what "internal" means.
 */
export function roomWithInternalStreamFields(
  room: RoomWithCredentials,
  queue?: readonly MediaQueueItem[],
): PublicRoom & {
  activeIngressId: string | null;
  activeStreamUrl: string | null;
  rtmpUrl: string | null;
  rtmpStreamKey: string | null;
} {
  return {
    ...stripInternalStreamFields(room, queue),
    activeIngressId: room.activeIngressId,
    activeStreamUrl: room.activeStreamUrl,
    rtmpUrl: room.rtmpUrl,
    rtmpStreamKey: room.rtmpStreamKey,
  };
}

// ── houses ────────────────────────────────────────────────────────────────

/** One membership as the API returns it — `userId`, not the column's name. */
export interface PublicHouseMember {
  userId: string;
  role: string;
  joinedAt: Date;
}

/**
 * The wire name stays `userId` even though the column is `oxy_user_id`.
 *
 * The rename happened in the SCHEMA, for consistency with the other 51 tables
 * that spell an Oxy account id `oxy_user_id`. Renaming it on the wire as well
 * would be a client-visible change with no reason behind it, so the serializer
 * maps back.
 */
function toPublicMember(member: HouseMemberRow): PublicHouseMember {
  return { userId: member.oxyUserId, role: member.role, joinedAt: member.joinedAt };
}

export interface PublicHouse {
  id: string;
  name: string;
  description: string | null;
  avatar: string | null;
  coverImage: string | null;
  /** The images' Oxy files, for a client with Oxy's image resolver (ADR 0043). */
  avatarFileId: string | null;
  coverImageFileId: string | null;
  createdBy: string;
  visibility: { discovery: string; rooms: string; join: string };
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
  members?: PublicHouseMember[];
  memberCount?: number;
}

/**
 * Serialize a house for a caller who has passed `canSeeHouse`.
 *
 * The member roster names every user in the house, so it is withheld from
 * non-members whenever the house is content-sealed (`rooms: members`) — those
 * callers may know the house exists without learning who is in it. When
 * `rooms: anyone`, participants are visible in the rooms anyway, so the roster
 * adds no disclosure and is kept. `memberCount` replaces the withheld roster so
 * the UI can still show how big the house is.
 *
 * `createdBy` deliberately survives the withholding: a discoverable sealed house
 * is one you might ask to be let into, which requires knowing who owns it. It is
 * the one member id a non-member is meant to learn.
 */
export function serializeHouseFor(
  house: HouseRow,
  members: readonly HouseMemberRow[],
  userId: string | undefined,
): PublicHouse {
  const base: PublicHouse = {
    id: house.id,
    name: house.name,
    description: house.description,
    avatar: spaceImageUrl(house.avatarFileId),
    coverImage: spaceImageUrl(house.coverImageFileId),
    avatarFileId: house.avatarFileId,
    coverImageFileId: house.coverImageFileId,
    createdBy: house.createdBy,
    // `visibility` was one subdocument and is three flat columns; rebuilt so the
    // wire shape is unchanged.
    visibility: {
      discovery: house.visibilityDiscovery,
      rooms: house.visibilityRooms,
      join: house.visibilityJoin,
    },
    tags: house.tags,
    createdAt: house.createdAt,
    updatedAt: house.updatedAt,
  };

  const sealed = house.visibilityRooms === HouseRooms.MEMBERS;
  if (sealed && !isMember(members, userId)) {
    return { ...base, memberCount: members.length };
  }

  return { ...base, members: members.map(toPublicMember) };
}
