import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { clearDb, connectDb, disconnectDb } from '../../../test/postgres';
import {
  createRoom,
  listRooms,
  parseRoomListingOrder,
  setRoomArchived,
  updateRoom,
} from '../rooms';
import { OwnerType, RoomStatus, RoomType, SpeakerPermission } from '../types';

/**
 * The two ranked live-room listings apps draw: the rooms of the people a reader
 * follows (`?following=true`, Mention's home row) and the trending rooms
 * (`?sort=trending`, the rail's Live Rooms). Both are filtered and ordered in
 * the listing's one query.
 */

beforeAll(connectDb);
afterEach(clearDb);
afterAll(disconnectDb);

const HOUR = 3_600_000;

async function liveRoom(
  title: string,
  host: string,
  options: { speakers?: string[]; listeners?: number; startedHoursAgo?: number } = {},
) {
  const room = await createRoom({
    title,
    host,
    ownerType: OwnerType.PROFILE,
    type: RoomType.TALK,
    status: RoomStatus.LIVE,
    participants: Array.from(
      { length: options.listeners ?? 0 },
      (_, index) => `${title}-listener-${index}`,
    ),
    speakers: [host, ...(options.speakers ?? [])],
    maxParticipants: 100,
    tags: [],
    speakerPermission: SpeakerPermission.INVITED,
  });
  await updateRoom(room.id, {
    startedAt: new Date(Date.now() - (options.startedHoursAgo ?? 0) * HOUR),
  });
  return room;
}

describe('parseRoomListingOrder', () => {
  it('reads trending and started, anything else as the default', () => {
    expect(parseRoomListingOrder('trending')).toBe('trending');
    expect(parseRoomListingOrder('started')).toBe('started');
    expect(parseRoomListingOrder('popular')).toBe('created');
    expect(parseRoomListingOrder(undefined)).toBe('created');
    expect(parseRoomListingOrder(['trending'])).toBe('created');
  });
});

describe('the rooms of the people a reader follows', () => {
  it('keeps a room hosted by, or with a speaker among, them, the latest started first', async () => {
    await liveRoom('stranger', 'u-stranger');
    await liveRoom('hosted', 'u-followed', { startedHoursAgo: 2 });
    await liveRoom('spoken', 'u-other', { speakers: ['u-followed-2'], startedHoursAgo: 1 });

    const listed = await listRooms({
      status: RoomStatus.LIVE,
      hostOrSpeakerIn: ['u-followed', 'u-followed-2'],
      order: 'started',
      limit: 20,
    });

    expect(listed.map((room) => room.title)).toEqual(['spoken', 'hosted']);
  });

  it('is empty when the reader follows no one', async () => {
    await liveRoom('stranger', 'u-stranger');
    expect(await listRooms({ status: RoomStatus.LIVE, hostOrSpeakerIn: [], limit: 20 })).toEqual(
      [],
    );
  });

  it('leaves out a room moderation archived', async () => {
    const room = await liveRoom('restricted', 'u-followed');
    await setRoomArchived(room.id, true);
    expect(
      await listRooms({
        status: RoomStatus.LIVE,
        hostOrSpeakerIn: ['u-followed'],
        order: 'started',
        limit: 20,
      }),
    ).toEqual([]);
  });
});

describe('the trending rooms', () => {
  it('rank listeners and speakers over age', async () => {
    await liveRoom('quiet', 'u-1', { listeners: 1 });
    await liveRoom('busy', 'u-2', { listeners: 30, startedHoursAgo: 1 });
    await liveRoom('talky', 'u-3', { listeners: 4, speakers: ['s-1', 's-2', 's-3'] });

    const listed = await listRooms({ status: RoomStatus.LIVE, order: 'trending', limit: 20 });

    expect(listed.map((room) => room.title)).toEqual(['busy', 'talky', 'quiet']);
  });

  it('let a room filling up now outrank one that filled up hours ago', async () => {
    await liveRoom('old', 'u-1', { listeners: 20, startedHoursAgo: 12 });
    await liveRoom('new', 'u-2', { listeners: 8 });

    const listed = await listRooms({ status: RoomStatus.LIVE, order: 'trending', limit: 20 });

    expect(listed.map((room) => room.title)).toEqual(['new', 'old']);
  });

  it('leave out a room moderation archived (spam, NSFW)', async () => {
    const room = await liveRoom('spam', 'u-1', { listeners: 100 });
    await setRoomArchived(room.id, true);
    await liveRoom('fine', 'u-2');

    const listed = await listRooms({ status: RoomStatus.LIVE, order: 'trending', limit: 20 });

    expect(listed.map((entry) => entry.title)).toEqual(['fine']);
  });
});
