/**
 * Radio rooms end to end: an admin attaches a station to a profile, it is enabled
 * (only once its terms were checked), its Live Room plays the station's stream
 * through the existing LiveKit URL ingress, and the ways down — the
 * claimed owner's switch and an admin's instant disable — each leave no live room behind.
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
import { radioFakes } from '../test/radioFakes';
import { clearDb, connectDb, disconnectDb } from '../test/postgres';
import { stubComplianceReviewers } from '../test/complianceReview';
import { createRoom, findRoomById, setRoomArchived } from '../db/rooms/rooms';
import {
  findLiveRoomIdsForStation,
  findRadioStationById,
  insertRadioStation,
  updateRadioStation,
} from '../db/rooms/radio';
import { OwnerType, RoomStatus, RoomType, SpeakerPermission } from '../db/rooms/types';
import { oxy } from '../oxyClient';
import { closeIO, initializeIO } from '../utils/socket';
import radioStationsRoutes, { radioStreamRouter, relayStreamsInUse } from './radioStations.routes';
import roomsRoutes, { ANONYMOUS_TOKEN_LIMIT_PER_MINUTE } from './rooms.routes';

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
  radioFakes.on();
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
  app.use('/api/radio-stations', radioStreamRouter);
  app.use('/api/rooms', signIn, roomsRoutes);
  const gate: express.RequestHandler = (req, res, next) =>
    (req as AuthRequest).user ? next() : void res.status(401).json({ message: 'Unauthorized' });
  app.use('/api/radio-stations', signIn, gate, radioStationsRoutes);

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
  radioFakes.reset();
});

afterEach(async () => {
  reviewers.restore();
  getMany.mockRestore();
  await clearDb();
});

afterAll(async () => {
  radioFakes.off();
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
    expect(radioFakes.ingressRequests).toEqual([]);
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
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('puts the station on air as a room that plays straight from the station, unrecorded', async () => {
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
      activeIngressId: null,
      activeStreamUrl: null,
    });
    // Nothing is pulled through LiveKit: the listener plays the station itself.
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('says so on the room, links the official site and carries the stream the listener plays', async () => {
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
    // The station's own public stream is what the listener plays; the room's stream credentials stay out.
    expect(listed.rooms[0]?.radio).toMatchObject({ playback: 'direct', streamUrl: STREAM });
    expect(wire).not.toContain('activeStreamUrl');
    expect(wire).not.toContain('rtmpStreamKey');

    const one = (await (await call(STRANGER, 'GET', `/rooms/${room?.id}`)).json()) as {
      room: { radio?: { stationName: string } };
    };
    expect(one.room.radio?.stationName).toBe('Radio Ejemplo');
  });

  it('shows the licence of a licensed station on its room, and nothing for the others', async () => {
    const licensed = await attach({
      licenceName: 'CC BY-NC-SA 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    });
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${licensed.id}/enable`);
    const listed = (await (await call(STRANGER, 'GET', '/rooms?status=live')).json()) as {
      rooms: Array<{ radio?: { licence?: { name: string; url: string } } }>;
    };
    expect(listed.rooms[0]?.radio?.licence).toEqual({
      name: 'CC BY-NC-SA 4.0',
      url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    });

    const half = await call(ADMIN, 'POST', '/radio-stations/admin/stations', {
      profileOxyUserId: 'oxy-other-profile',
      stationName: 'X',
      officialSiteUrl: SITE,
      streamUrl: STREAM,
      licenceName: 'CC BY-NC-SA 4.0',
    });
    expect(half.status).toBe(400);
  });

  it('plays an Ogg stream served as application/ogg', async () => {
    const station = await attach();
    radioFakes.upstream = { statusCode: 200, contentType: 'application/ogg' };
    const res = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(res.status).toBe(200);
  });

  it('stays off, with no room, when the station stream is not audio or not reachable', async () => {
    const station = await attach();
    radioFakes.upstream = { statusCode: 200, contentType: 'text/html' };
    const notAudio = await call(
      ADMIN,
      'POST',
      `/radio-stations/admin/stations/${station.id}/enable`,
    );
    expect(notAudio.status).toBe(400);

    radioFakes.upstream = { statusCode: 503, contentType: 'audio/mpeg' };
    const down = await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    expect(down.status).toBe(502);

    expect((await findRadioStationById(station.id))?.enabled).toBe(false);
    expect(await liveRoomOf(station.id)).toBeUndefined();
    expect(radioFakes.ingressRequests).toEqual([]);
  });

  it('has nothing to join on LiveKit: the token route says the room plays from the station', async () => {
    const station = await attach();
    await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`);
    const room = await liveRoomOf(station.id);
    const res = await call(STRANGER, 'POST', `/rooms/${room?.id}/token`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe('radio_room');
  });

  it('lists an http-only station with its relay URL, and there is nothing to join on LiveKit', async () => {
    const station = await attach({ streamUrl: 'http://stream.example.org/live.mp3' });
    expect(
      (await call(ADMIN, 'POST', `/radio-stations/admin/stations/${station.id}/enable`)).status,
    ).toBe(200);
    const room = await liveRoomOf(station.id);
    expect(radioFakes.ingressRequests).toEqual([]);
    const listed = (await (await call(STRANGER, 'GET', '/rooms?status=live')).json()) as {
      rooms: Array<{ radio?: Record<string, unknown> }>;
    };
    expect(listed.rooms[0]?.radio).toMatchObject({
      playback: 'direct',
      streamUrl: `https://api.syra.fm/api/radio-stations/${station.id}/stream`,
    });
    expect(JSON.stringify(listed)).not.toContain('stream.example.org/live.mp3');
    expect((await call(STRANGER, 'POST', `/rooms/${room?.id}/token`)).status).toBe(400);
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
});

describe('listening without signing in', () => {
  const liveKit = { key: 'test-key', secret: 'test-secret-test-secret-test-secret-1234' };
  beforeEach(() => {
    process.env.LIVEKIT_API_KEY = liveKit.key;
    process.env.LIVEKIT_API_SECRET = liveKit.secret;
    process.env.LIVEKIT_URL = 'wss://livekit.example';
  });

  /** A host's own broadcast: the kind of room anyone may listen to. */
  async function publicBroadcast() {
    return createRoom({
      host: 'someone',
      ownerType: OwnerType.PROFILE,
      status: RoomStatus.LIVE,
      participants: [],
      speakers: ['someone'],
      maxParticipants: 100,
      tags: [],
      speakerPermission: SpeakerPermission.INVITED,
      title: 'Broadcast',
      type: RoomType.BROADCAST,
    });
  }

  async function grantsOf(token: string) {
    const { TokenVerifier } = await import('livekit-server-sdk');
    const claims = await new TokenVerifier(liveKit.key, liveKit.secret).verify(token);
    return { video: claims.video, identity: claims.sub };
  }

  it('gives a public broadcast a subscribe-only token, and nothing else', async () => {
    const room = await publicBroadcast();

    const res = await call(undefined, 'POST', `/rooms/${room?.id}/token`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; url: string; anonymous: boolean };
    expect(body).toMatchObject({ anonymous: true, url: 'wss://livekit.example' });
    const { video, identity } = await grantsOf(body.token);
    expect(identity).toMatch(/^anon_/);
    expect(video).toMatchObject({
      roomJoin: true,
      room: `room_${room?.id}`,
      canSubscribe: true,
      canPublish: false,
      canPublishData: false,
      canUpdateOwnMetadata: false,
      roomAdmin: false,
    });
    expect(video?.canPublishSources ?? []).toEqual([]);
    // Each listener is its own nobody.
    const again = (await (await call(undefined, 'POST', `/rooms/${room?.id}/token`)).json()) as {
      token: string;
    };
    expect((await grantsOf(again.token)).identity).not.toBe(identity);
  });

  it('keeps every other room for signed-in people', async () => {
    const base = {
      host: 'someone',
      ownerType: OwnerType.PROFILE,
      status: RoomStatus.LIVE,
      participants: [],
      speakers: ['someone'],
      maxParticipants: 100,
      tags: [],
      speakerPermission: SpeakerPermission.INVITED,
    };
    const talk = await createRoom({ ...base, title: 'Talk', type: RoomType.TALK });
    const archived = await createRoom({ ...base, title: 'B', type: RoomType.BROADCAST });
    await setRoomArchived(archived.id, true);

    expect((await call(undefined, 'POST', `/rooms/${talk.id}/token`)).status).toBe(401);
    expect((await call(undefined, 'POST', `/rooms/${archived.id}/token`)).status).toBe(401);
    expect((await call(undefined, 'POST', '/rooms/not-a-room/token')).status).toBe(404);
  });

  it('limits how many anonymous tokens one address may ask for, and not a signed-in caller', async () => {
    const room = await publicBroadcast();
    const statuses: number[] = [];
    for (let i = 0; i < ANONYMOUS_TOKEN_LIMIT_PER_MINUTE + 3; i += 1) {
      statuses.push((await call(undefined, 'POST', `/rooms/${room?.id}/token`)).status);
    }
    expect(statuses.filter((s) => s === 200).length).toBeLessThanOrEqual(
      ANONYMOUS_TOKEN_LIMIT_PER_MINUTE,
    );
    expect(statuses.slice(-3)).toEqual([429, 429, 429]);
    // A signed-in listener is not held by it.
    expect((await call(STRANGER, 'POST', `/rooms/${room?.id}/token`)).status).toBe(200);
  });
});

let relaySeed = 0;

describe('the relayed stream', () => {
  async function relayStation(
    fields: Parameters<typeof updateRadioStation>[1] = {},
    playback: 'relay' | 'direct' = 'relay',
  ) {
    const created = await insertRadioStation({
      profileOxyUserId: `relay-${playback}-${(relaySeed += 1)}`,
      stationName: 'Radio Relé',
      officialSiteUrl: SITE,
      streamUrl:
        playback === 'relay'
          ? 'http://stream.example.org/live.mp3'
          : 'https://stream.example.org/live.mp3',
      termsCheckedAt: new Date(),
      createdByOxyUserId: ADMIN,
    });
    if (!created) throw new Error('no station');
    return (await updateRadioStation(created.id, { enabled: true, ...fields })) ?? created;
  }
  const get = (id: string) => fetch(`${baseUrl}/api/radio-stations/${id}/stream`);

  it("passes the station's bytes through unchanged, uncached, and lets go of the counter", async () => {
    const station = await relayStation();
    const audio = [Buffer.from('ID3-frame-1-'), Buffer.from('frame-2-'), Buffer.from('frame-3')];
    radioFakes.upstream = { statusCode: 200, contentType: 'audio/mpeg', chunks: audio };
    const res = await get(station.id);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.concat(audio))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(relayStreamsInUse()).toBe(0);
  });

  it('keeps a stream flowing for as long as the listener listens, not just until the request is read', async () => {
    const station = await relayStation();
    // A slow station: a frame every 40 ms for a while.
    const frames = Array.from({ length: 12 }, (_, i) => Buffer.from(`frame-${i}-`));
    const slow = (async function* () {
      for (const frame of frames) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        yield frame;
      }
    })();
    const { Readable } = await import('node:stream');
    radioFakes.upstream = {
      statusCode: 200,
      contentType: 'audio/mpeg',
      body: Readable.from(slow),
    };
    const res = await get(station.id);
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe(frames.map(String).join(''));
  });

  it('stops the station the moment the listener goes away, and lets go of the counter', async () => {
    const station = await relayStation();
    const { Readable } = await import('node:stream');
    let destroyed = false;
    const endless = new Readable({
      read() {
        setTimeout(() => this.push(Buffer.alloc(512, 1)), 10);
      },
      destroy(error, callback) {
        destroyed = true;
        callback(error);
      },
    });
    radioFakes.upstream = { statusCode: 200, contentType: 'audio/mpeg', body: endless };
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/api/radio-stations/${station.id}/stream`, {
      signal: controller.signal,
    });
    const reader = res.body?.getReader();
    await reader?.read();
    expect(relayStreamsInUse()).toBe(1);
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(destroyed).toBe(true);
    expect(relayStreamsInUse()).toBe(0);
  });

  it('answers only for a registered, enabled station whose stream is http', async () => {
    radioFakes.upstream = {
      statusCode: 200,
      contentType: 'audio/mpeg',
      chunks: [Buffer.from('x')],
    };
    const direct = await relayStation({}, 'direct');
    expect((await get(direct.id)).status).toBe(404);
    const off = await relayStation({ enabled: false });
    expect((await get(off.id)).status).toBe(404);
    const disabled = await relayStation({ enabled: false, adminDisabledAt: new Date() });
    expect((await get(disabled.id)).status).toBe(404);
    expect((await get('not-a-station')).status).toBe(404);
  });

  it('says so when the station is not answering as audio', async () => {
    const station = await relayStation();
    radioFakes.upstream = {
      statusCode: 200,
      contentType: 'text/html',
      chunks: [Buffer.from('<html>')],
    };
    expect((await get(station.id)).status).toBe(502);
    radioFakes.upstream = {
      statusCode: 503,
      contentType: 'audio/mpeg',
      chunks: [Buffer.from('x')],
    };
    expect((await get(station.id)).status).toBe(502);
  });
});
