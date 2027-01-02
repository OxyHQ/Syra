/**
 * A room's category and language over HTTP: what the create picker sends is kept,
 * what it leaves out comes from the host's profile, a value that is not one is
 * refused, and the listing filters and ranks by them.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { clearDb, connectDb, disconnectDb } from '../test/postgres';
import { signedIn } from '../test/signedInRequest';
import { oxy } from '../oxyClient';
import roomsRoutes from './rooms.routes';

const HOST = 'oxy-category-host';

let server: Server;
let baseUrl: string;
let getMany: ReturnType<typeof spyOn>;

beforeAll(async () => {
  await connectDb();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signedIn(req as AuthRequest, HOST);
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

beforeEach(() => {
  getMany = spyOn(oxy.users, 'getMany').mockResolvedValue([
    { id: HOST, languages: ['pt-BR', 'en-US'] } as never,
  ]);
});

afterEach(async () => {
  getMany.mockRestore();
  await clearDb();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await disconnectDb();
});

async function create(body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/rooms`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'A room', ...body }),
  });
  return { status: res.status, body: (await res.json()) as { room?: Record<string, unknown> } };
}

describe('creating a room', () => {
  it('keeps the category and language the host picked', async () => {
    const { status, body } = await create({ category: 'sports', language: 'es-MX' });
    expect(status).toBe(201);
    expect(body.room).toMatchObject({ category: 'sports', language: 'es' });
  });

  it("takes what is left out from the host's profile and their last room", async () => {
    await create({ category: 'news', language: 'en' });
    const { body } = await create({});
    // Language: the profile's primary locale, `pt-BR` → `pt`. Category: their last room's.
    expect(body.room).toMatchObject({ category: 'news', language: 'pt' });
  });

  it('creates the room without them when the profile says nothing', async () => {
    getMany.mockResolvedValue([{ id: HOST } as never]);
    const { status, body } = await create({});
    expect(status).toBe(201);
    expect(body.room?.category ?? null).toBeNull();
    expect(body.room?.language ?? null).toBeNull();
  });

  it('survives a profile that cannot be read', async () => {
    getMany.mockRejectedValue(new Error('oxy down'));
    const { status, body } = await create({ category: 'talk' });
    expect(status).toBe(201);
    expect(body.room).toMatchObject({ category: 'talk' });
  });

  it('refuses a category or language that is not one', async () => {
    expect((await create({ category: 'gossip' })).status).toBe(400);
    expect((await create({ language: 'Spanish please' })).status).toBe(400);
  });
});

describe('listing rooms', () => {
  it('filters by category and language, ignoring an unknown filter value', async () => {
    await create({ title: 'a', category: 'music', language: 'es' });
    await create({ title: 'b', category: 'news', language: 'en' });

    const titles = async (query: string) =>
      (
        (await (await fetch(`${baseUrl}/api/rooms?status=scheduled${query}`)).json()) as {
          rooms: Array<{ title: string }>;
        }
      ).rooms
        .map((room) => room.title)
        .sort();

    expect(await titles('&category=music')).toEqual(['a']);
    expect(await titles('&language=en')).toEqual(['b']);
    expect(await titles('&category=music&language=en')).toEqual([]);
    expect(await titles('&category=gossip')).toEqual(['a', 'b']);
    expect(await titles('&sort=trending&preferLanguage=es')).toHaveLength(2);
  });
});
