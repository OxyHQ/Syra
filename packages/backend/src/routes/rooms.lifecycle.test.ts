/**
 * Leaving a live room's session — ending it, stopping it, deleting it — and who
 * hears about it.
 *
 * The bug this pins: deleting a live room answered 400 ("End it first"), so an
 * app's Delete Room on the room it was in always failed, and `/end` and `/stop`
 * cut everyone's LiveKit audio without telling the room's sockets, because the
 * emitters read a `global.io` nothing ever assigned. Each case asserts the row,
 * the LiveKit teardown and the socket events together: a 200 alone proves none
 * of them.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, mock } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import type { Server as SocketIOServer } from 'socket.io';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { clearDb, connectDb, disconnectDb } from '../test/postgres';
import { signedIn } from '../test/signedInRequest';
import { createRoom, findRoomById } from '../db/rooms/rooms';
import { OwnerType, RoomStatus, RoomType, SpeakerPermission } from '../db/rooms/types';
import * as realLiveKit from '../utils/livekit';
import { closeIO, initializeIO } from '../utils/socket';
import roomsRoutes from './rooms.routes';

// ── The LiveKit boundary ──────────────────────────────────────────────────────

/** Captured by value: `realLiveKit` is a live binding the mock replaces. */
const realDeleteLiveKitRoom = realLiveKit.deleteLiveKitRoomForRoom;
/** Room ids THIS suite created — the scope of the fake below. */
const suiteRoomIds = new Set<string>();
/** The rooms whose LiveKit room the handler deleted. */
const deletedLiveKitRooms: string[] = [];

mock.module('../utils/livekit', () => ({
  ...realLiveKit,
  deleteLiveKitRoomForRoom: async (roomId: string) => {
    if (!suiteRoomIds.has(roomId)) return realDeleteLiveKitRoom(roomId);
    deletedLiveKitRooms.push(roomId);
  },
}));

// ── The socket server ─────────────────────────────────────────────────────────

interface Emitted {
  readonly namespace: string;
  readonly to: string | null;
  readonly event: string;
  readonly payload: unknown;
}

const emitted: Emitted[] = [];

/** The two shapes the emitters use: `io.emit` and `io.of(ns).to(group).emit`. */
const fakeIO = {
  emit: (event: string, payload: unknown) => {
    emitted.push({ namespace: '/', to: null, event, payload });
    return true;
  },
  of: (namespace: string) => ({
    to: (group: string) => ({
      emit: (event: string, payload: unknown) => {
        emitted.push({ namespace, to: group, event, payload });
        return true;
      },
    }),
  }),
  close: () => {},
} as unknown as SocketIOServer;

// ── Fixtures ──────────────────────────────────────────────────────────────────

const HOST = 'oxy-lifecycle-host';
const STRANGER = 'oxy-lifecycle-stranger';
const VIEWER_HEADER = 'x-test-viewer';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  await connectDb();
  initializeIO(fakeIO);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const viewer = req.headers[VIEWER_HEADER];
    if (typeof viewer === 'string' && viewer.length > 0) {
      signedIn(req as AuthRequest, viewer);
    }
    next();
  });
  app.use('/api/rooms', roomsRoutes);

  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await clearDb();
  suiteRoomIds.clear();
  deletedLiveKitRooms.length = 0;
  emitted.length = 0;
});

afterAll(async () => {
  closeIO();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await disconnectDb();
});

async function seedRoom(status: RoomStatus): Promise<string> {
  const room = await createRoom({
    title: 'Lifecycle room',
    host: HOST,
    type: RoomType.TALK,
    ownerType: OwnerType.PROFILE,
    status,
    participants: [HOST, 'oxy-lifecycle-listener'],
    speakers: [HOST],
    maxParticipants: 100,
    tags: [],
    speakerPermission: SpeakerPermission.INVITED,
    recordingEnabled: false,
  });
  suiteRoomIds.add(room.id);
  return room.id;
}

function send(method: 'DELETE' | 'POST', path: string, viewer: string): Promise<Response> {
  return fetch(`${baseUrl}/api/rooms/${path}`, { method, headers: { [VIEWER_HEADER]: viewer } });
}

/** The `room:ended` events the room's own sockets were sent. */
function endedNotices(roomId: string): Emitted[] {
  return emitted.filter(
    (event) =>
      event.event === 'room:ended' && event.namespace === '/rooms' && event.to === `room:${roomId}`,
  );
}

function liveListingSignals(): Emitted[] {
  return emitted.filter((event) => event.event === 'rooms:live:updated' && event.to === null);
}

// ── Deleting ──────────────────────────────────────────────────────────────────

describe('DELETE /rooms/:id', () => {
  it('deletes a live room: its LiveKit room goes, everyone in it and the listings are told', async () => {
    const id = await seedRoom(RoomStatus.LIVE);

    const response = await send('DELETE', id, HOST);

    expect(response.status).toBe(200);
    expect(await findRoomById(id)).toBeUndefined();
    expect(deletedLiveKitRooms).toEqual([id]);
    expect(endedNotices(id)).toHaveLength(1);
    expect(endedNotices(id)[0]?.payload).toMatchObject({ roomId: id });
    expect(liveListingSignals()).toHaveLength(1);
  });

  it('deletes a scheduled room without a session to close', async () => {
    const id = await seedRoom(RoomStatus.SCHEDULED);

    const response = await send('DELETE', id, HOST);

    expect(response.status).toBe(200);
    expect(await findRoomById(id)).toBeUndefined();
    expect(deletedLiveKitRooms).toEqual([]);
    expect(endedNotices(id)).toEqual([]);
  });

  it('refuses anyone but a manager, and leaves the live room as it was', async () => {
    const id = await seedRoom(RoomStatus.LIVE);

    const response = await send('DELETE', id, STRANGER);

    expect(response.status).toBe(403);
    expect((await findRoomById(id))?.status).toBe(RoomStatus.LIVE);
    expect(deletedLiveKitRooms).toEqual([]);
    expect(emitted).toEqual([]);

    // The same request succeeds for the host, so the refusal is about who asked.
    expect((await send('DELETE', id, HOST)).status).toBe(200);
  });
});

// ── Ending and stopping ───────────────────────────────────────────────────────

describe('closing a live session tells the room', () => {
  it('/end ends the room, deletes its LiveKit room and sends room:ended', async () => {
    const id = await seedRoom(RoomStatus.LIVE);

    const response = await send('POST', `${id}/end`, HOST);

    expect(response.status).toBe(200);
    expect((await findRoomById(id))?.status).toBe(RoomStatus.ENDED);
    expect(deletedLiveKitRooms).toEqual([id]);
    expect(endedNotices(id)).toHaveLength(1);
    expect(liveListingSignals()).toHaveLength(1);
  });

  it('/stop puts the room back to scheduled and sends room:ended', async () => {
    const id = await seedRoom(RoomStatus.LIVE);

    const response = await send('POST', `${id}/stop`, HOST);

    expect(response.status).toBe(200);
    expect((await findRoomById(id))?.status).toBe(RoomStatus.SCHEDULED);
    expect(deletedLiveKitRooms).toEqual([id]);
    expect(endedNotices(id)).toHaveLength(1);
    expect(liveListingSignals()).toHaveLength(1);
  });
});
