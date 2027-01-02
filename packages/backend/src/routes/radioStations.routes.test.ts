/**
 * Radio rooms end to end: an admin attaches a station to a profile, it is enabled
 * (only once its terms were checked), its Live Room plays the station's stream
 * through the existing LiveKit URL ingress, and the three ways down — the
 * claimed owner's switch, an admin's instant disable and a "Retirar" request that
 * an admin answers — each leave no live room behind.
 *
 * LiveKit and the upstream probe are the two boundaries faked, each only while
 * this file runs (the suite shares one process, and other files use the real
 * ones): what is asserted is the station, the room and what LiveKit was asked.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import type { Server as SocketIOServer } from 'socket.io';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { clearDb, connectDb, disconnectDb } from '../test/postgres';
import { stubComplianceReviewers } from '../test/complianceReview';
import { findRoomById } from '../db/rooms/rooms';
import { findLiveRoomIdsForStation, findRadioStationById } from '../db/rooms/radio';
import { RoomStatus } from '../db/rooms/types';
import { oxy } from '../oxyClient';
import * as realLiveKit from '../utils/livekit';
import * as realUpstream from '../utils/safeUpstreamFetch';
import { closeIO, initializeIO } from '../utils/socket';
import { handleRadioIngressEnded } from '../services/radioStations/radioRooms';
import radioStationsPublic, { authRouter as radioStationsAuth } from './radioStations.routes';
import roomsRoutes from './rooms.routes';

// ── The boundaries ────────────────────────────────────────────────────────────

let fakesOn = false;
const realEnsure = realLiveKit.ensureLiveKitRoomForRoom;
const realCreateIngress = realLiveKit.createRoomUrlIngress;
const realDeleteIngress = realLiveKit.deleteIngress;
const realDeleteRoom = realLiveKit.deleteLiveKitRoomForRoom;
const realFetch = realUpstream.fetchUpstreamFollowingRedirects;

const ingressRequests: Array<{ roomId: string; url: string }> = [];
const deletedIngresses: string[] = [];
let ingressCounter = 0;
/** What the station's server answers the probe with. */
let upstream = { statusCode: 200, contentType: 'audio/mpeg' };

mock.module('../utils/livekit', () => ({
  ...realLiveKit,
  ensureLiveKitRoomForRoom: async (...args: Parameters<typeof realEnsure>) =>
    fakesOn ? undefined : realEnsure(...args),
  createRoomUrlIngress: async (roomId: string, url: string) => {
    if (!fakesOn) return realCreateIngress(roomId, url);
    ingressRequests.push({ roomId, url });
    ingressCounter += 1;
    return { ingressId: `ingress-${ingressCounter}` } as Awaited<
      ReturnType<typeof realCreateIngress>
    >;
  },
  deleteIngress: async (ingressId: string) => {
    if (!fakesOn) return realDeleteIngress(ingressId);
    deletedIngresses.push(ingressId);
  },
  deleteLiveKitRoomForRoom: async (roomId: string) =>
    fakesOn ? undefined : realDeleteRoom(roomId),
}));

mock.module('../utils/safeUpstreamFetch', () => ({
  ...realUpstream,
  fetchUpstreamFollowingRedirects: async (...args: Parameters<typeof realFetch>) => {
    if (!fakesOn) return realFetch(...args);
    return {
      response: {
        statusCode: upstream.statusCode,
        headers: { 'content-type': upstream.contentType },
        destroy: () => {},
      },
      finalUrl: String(args[0]),
    };
  },
}));

const fakeIO = {
  emit: () => true,
  of: () => ({ to: () => ({ emit: () => true }) }),
  close: () => {},
} as unknown as SocketIOServer;

// ── The server, mounted as `server.ts` mounts it ──────────────────────────────

const ADMIN = 'oxy-radio-admin';
const OWNER = 'oxy-radio-owner';
const STRANGER = 'oxy-radio-stranger';
const PROFILE = 'oxy-imported-profile';
const STREAM = 'https://stream.example.org/live.mp3';
const SITE = 'https://radio.example.org';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  fakesOn = true;
  await connectDb();
  initializeIO(fakeIO);

  const app = express();
  app.use(express.json());
  const signIn: express.RequestHandler = (req, _res, next) => {
    const viewer = req.headers['x-test-viewer'];
    if (typeof viewer === 'string' && viewer) {
      Object.assign(req as AuthRequest, {
        user: { id: viewer },
        userId: viewer,
        sessionId: `session-${viewer}`,
        accessToken: `token-${viewer}`,
      });
    }
    next();
  };
  app.use('/api/radio-stations', signIn, radioStationsPublic);
  app.use('/api/rooms', signIn, roomsRoutes);
  const gate: express.RequestHandler = (req, res, next) =>
    (req as AuthRequest).user ? next() : void res.status(401).json({ message: 'Unauthorized' });
  app.use('/api/radio-stations', signIn, gate, radioStationsAuth);

  server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no test server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

let reviewers: ReturnType<typeof stubComplianceReviewers>;
let getMany: ReturnType<typeof spyOn>;

beforeEach(() => {
  reviewers = stubComplianceReviewers([ADMIN]);
  getMany = spyOn(oxy.users, 'getMany').mockResolvedValue([
    { id: PROFILE, username: 'gothamist', languages: ['es-MX'] } as never,
  ]);
  upstream = { statusCode: 200, contentType: 'audio/mpeg' };
});

afterEach(async () => {
  reviewers.restore();
  getMany.mockRestore();
  await clearDb();
  ingressRequests.length = 0;
  deletedIngresses.length = 0;
});

afterAll(async () => {
  fakesOn = false;
  closeIO();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await disconnectDb();
});

function call(
  viewer: string | undefined,
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<globalThis.Response> {
  return fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(viewer ? { 'x-test-viewer': viewer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

interface StationBody {
  station: {
    id: string;
    enabled: boolean;
    language: string | null;
    category: string | null;
    termsCheckedAt: string | null;
    adminDisabledAt: string | null;
    streamUrl: string;
  };
}

/** A station attached by the admin, off, with the terms confirmed unless said otherwise. */
async function attach(extra: Record<string, unknown> = {}): Promise<StationBody['station']> {
  const res = await call(ADMIN, 'POST', '/radio-stations/admin/stations', {
    profileOxyUserId: PROFILE,
    stationName: 'Radio Ejemplo',
    officialSiteUrl: SITE,
    streamUrl: STREAM,
    category: 'music',
    termsChecked: true,
    claimedByOxyUserId: OWNER,
    ...extra,
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as StationBody).station;
}

async function liveRoomOf(stationId: string) {
  const [roomId] = await findLiveRoomIdsForStation(stationId);
  return roomId ? findRoomById(roomId) : undefined;
}

describe('attaching a station', () => {
  it('is for compliance reviewers only', async () => {
    const body = {
      profileOxyUserId: PROFILE,
      stationName: 'X',
      officialSiteUrl: SITE,
      streamUrl: STREAM,
    };
    expect((await call(undefined, 'POST', '/radio-stations/admin/stations', body)).status).toBe(
      401,
    );
    expect((await call(STRANGER, 'POST', '/radio-stations/admin/stations', body)).status).toBe(403);
    expect((await call(OWNER, 'GET', '/radio-stations/admin/stations')).status).toBe(403);
  });

  it('leaves the station OFF and takes its language from the profile', async () => {
    const station = await attach({ language: undefined });
    expect(station.enabled).toBe(false);
    expect(station.language).toBe('es');
    expect(station.category).toBe('music');
    expect(await liveRoomOf(station.id)).toBeUndefined();
    expect(ingressRequests).toEqual([]);
  });

  it('refuses a second station for the same profile, a missing profile and bad input', async () => {
    await attach();
    const again = await call(ADMIN, 'POST', '/radio-stations/admin/stations', {
      profileOxyUserId: PROFILE,
      stationName: 'Otra',
      officialSiteUrl: SITE,
      streamUrl: STREAM,
    });
    expect(again.status).toBe(409);

    getMany.mockResolvedValue([]);
    const missing = await call(ADMIN, 'POST', '/radio-stations/admin/stations', {
      profileOxyUserId: 'oxy-nobody',
      stationName: 'Otra',
      officialSiteUrl: SITE,
      streamUrl: STREAM,
    });
    expect(missing.status).toBe(404);

    const badUrl = await call(ADMIN, 'POST', '/radio-stations/admin/stations', {
      profileOxyUserId: PROFILE,
      stationName: 'Otra',
      officialSiteUrl: 'javascript:alert(1)',
      streamUrl: STREAM,
    });
    expect(badUrl.status).toBe(400);
  });
});

describe('enabling a station', () => {
  it('needs its terms checked, and the database says the same', async () => {
    const station = await attach({ termsChecked: false });
    const res = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe('radio_terms_not_checked');
    expect((await findRadioStationById(station.id))?.enabled).toBe(false);
    expect(ingressRequests).toEqual([]);
  });

  it('puts the station on air through the existing URL ingress, unrecorded', async () => {
    const station = await attach();
    const res = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(res.status).toBe(200);

    const room = await liveRoomOf(station.id);
    expect(room).toMatchObject({
      status: RoomStatus.LIVE,
      type: 'broadcast',
      host: PROFILE,
      title: 'Radio Ejemplo',
      category: 'music',
      language: 'es',
      recordingEnabled: false,
      radioStationId: station.id,
      activeStreamUrl: STREAM,
    });
    expect(ingressRequests).toEqual([{ roomId: room?.id ?? '', url: STREAM }]);
  });

  it('says so on the room, links the official site and never shows the stream URL', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const room = await liveRoomOf(station.id);

    const listed = (await (await call(STRANGER, 'GET', '/rooms?status=live')).json()) as {
      rooms: Array<Record<string, unknown>>;
    };
    expect(listed.rooms).toHaveLength(1);
    expect(listed.rooms[0]).toMatchObject({
      id: room?.id,
      category: 'music',
      language: 'es',
      radio: { id: station.id, stationName: 'Radio Ejemplo', officialSiteUrl: SITE },
    });
    const wire = JSON.stringify(listed);
    expect(wire).not.toContain(STREAM);
    expect(wire).not.toContain('activeStreamUrl');

    const one = (await (await call(STRANGER, 'GET', `/rooms/${room?.id}`)).json()) as {
      room: { radio?: { stationName: string } };
    };
    expect(one.room.radio?.stationName).toBe('Radio Ejemplo');
  });

  it('stays off, with no room, when the station stream is not audio or not reachable', async () => {
    const station = await attach();
    upstream = { statusCode: 200, contentType: 'text/html' };
    const notAudio = await call(
      ADMIN,
      'POST',
      `/radio-stations/admin/stations/${station.id}/enable`,
    );
    expect(notAudio.status).toBe(400);

    upstream = { statusCode: 503, contentType: 'audio/mpeg' };
    const down = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(down.status).toBe(502);

    expect((await findRadioStationById(station.id))?.enabled).toBe(false);
    expect(await liveRoomOf(station.id)).toBeUndefined();
    expect(ingressRequests).toEqual([]);
  });

  it('cannot be edited while it is on the air', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const edit = await call(ADMIN, 'PATCH', `/radio-stations/admin/stations/${station.id}`, {
      streamUrl: 'https://other.example.org/x.mp3',
    });
    expect(edit.status).toBe(409);
    expect((await findRadioStationById(station.id))?.streamUrl).toBe(STREAM);
  });
});

describe('the ways down', () => {
  it('lets the claimed owner switch it off and on, and only the owner', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);

    expect(
      (await call(STRANGER, 'PATCH', `/radio-stations/${station.id}/owner`, { enabled: false }))
        .status,
    ).toBe(403);
    expect(await liveRoomOf(station.id)).toBeDefined();

    const off = await call(OWNER, 'PATCH', `/radio-stations/${station.id}/owner`, {
      enabled: false,
    });
    expect(off.status).toBe(200);
    expect(await liveRoomOf(station.id)).toBeUndefined();
    expect(deletedIngresses.length).toBeGreaterThan(0);

    const on = await call(OWNER, 'PATCH', `/radio-stations/${station.id}/owner`, { enabled: true });
    expect(on.status).toBe(200);
    expect(await liveRoomOf(station.id)).toBeDefined();

    const mine = (await (await call(OWNER, 'GET', '/radio-stations/mine')).json()) as {
      stations: Array<{ id: string }>;
    };
    expect(mine.stations.map((s) => s.id)).toEqual([station.id]);
  });

  it('lets an admin disable it instantly, and the owner cannot undo that', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);

    const off = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/disable`);
    expect(off.status).toBe(200);
    expect(await liveRoomOf(station.id)).toBeUndefined();

    const retry = await call(OWNER, 'PATCH', `/radio-stations/${station.id}/owner`, {
      enabled: true,
    });
    expect(retry.status).toBe(403);
    expect(((await retry.json()) as { code: string }).code).toBe('radio_admin_disabled');
    expect(await liveRoomOf(station.id)).toBeUndefined();

    const back = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(back.status).toBe(200);
    expect(await liveRoomOf(station.id)).toBeDefined();
  });

  it('removes the station and its room for the owner', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const res = await call(OWNER, 'DELETE', `/radio-stations/${station.id}/owner`);
    expect(res.status).toBe(200);
    expect(await findRadioStationById(station.id)).toBeUndefined();
    expect(await liveRoomOf(station.id)).toBeUndefined();
  });

  it('takes "Retirar" from anyone, shows it to admins only, and a disabling answer ends the room', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);

    const anonymous = await call(
      undefined,
      'POST',
      `/radio-stations/${station.id}/removal-requests`,
      {
        reason: 'We are the station and we do not authorise this',
        contact: 'legal@example.org',
      },
    );
    expect(anonymous.status).toBe(201);
    const signedIn = await call(
      STRANGER,
      'POST',
      `/radio-stations/${station.id}/removal-requests`,
      {
        reason: 'Not theirs',
      },
    );
    expect(signedIn.status).toBe(201);
    const empty = await call(STRANGER, 'POST', `/radio-stations/${station.id}/removal-requests`, {
      reason: '  ',
    });
    expect(empty.status).toBe(400);
    // A request alone takes nothing down.
    expect(await liveRoomOf(station.id)).toBeDefined();

    expect((await call(STRANGER, 'GET', '/radio-stations/admin/removal-requests')).status).toBe(
      403,
    );
    const queue = (await (
      await call(ADMIN, 'GET', '/radio-stations/admin/removal-requests')
    ).json()) as {
      requests: Array<{ id: string; contact: string | null; requesterOxyUserId: string | null }>;
    };
    expect(queue.requests).toHaveLength(2);
    expect(queue.requests[0]).toMatchObject({
      contact: 'legal@example.org',
      requesterOxyUserId: null,
    });

    const resolved = await call(
      ADMIN,
      'POST',
      `/radio-stations/admin/removal-requests/${queue.requests[0]?.id}/resolve`,
      { resolution: 'disabled' },
    );
    expect(resolved.status).toBe(200);
    expect(await liveRoomOf(station.id)).toBeUndefined();
    expect((await findRadioStationById(station.id))?.adminDisabledAt).not.toBeNull();

    const twice = await call(
      ADMIN,
      'POST',
      `/radio-stations/admin/removal-requests/${queue.requests[0]?.id}/resolve`,
      { resolution: 'dismissed' },
    );
    expect(twice.status).toBe(409);
  });

  it('404s a request for a station that does not exist', async () => {
    const res = await call(undefined, 'POST', '/radio-stations/not-a-station/removal-requests', {
      reason: 'x',
    });
    expect(res.status).toBe(404);
  });
});

describe('a stream that drops', () => {
  it('restarts once, then ends the room instead of looping', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const room = await liveRoomOf(station.id);
    expect(room).toBeDefined();
    if (!room) return;

    // First drop: the stream is started again on the same room.
    expect(await handleRadioIngressEnded(room)).toBe(true);
    expect(ingressRequests).toHaveLength(2);
    expect((await liveRoomOf(station.id))?.id).toBe(room.id);

    // A second drop inside the window: the room ends, the station stays enabled.
    const again = await findRoomById(room.id);
    if (!again) throw new Error('room disappeared');
    expect(await handleRadioIngressEnded(again)).toBe(true);
    expect(ingressRequests).toHaveLength(2);
    expect(await liveRoomOf(station.id)).toBeUndefined();
    const after = await findRadioStationById(station.id);
    expect(after?.enabled).toBe(true);
    expect(after?.lastErrorAt).not.toBeNull();
  });

  it('is not its business when the room is not a radio room', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const room = await liveRoomOf(station.id);
    if (!room) throw new Error('no room');
    expect(await handleRadioIngressEnded({ ...room, radioStationId: null })).toBe(false);
  });
});
