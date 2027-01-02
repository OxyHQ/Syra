import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { clearDb, connectDb, disconnectDb } from '../../../test/postgres';
import {
  insertRadioStation,
  insertRemovalRequest,
  listRemovalRequests,
  resolveRemovalRequest,
  updateRadioStation,
} from '../radio';
import {
  createRoom,
  findLatestCategoryForHost,
  listRooms,
  parseLanguageCode,
  parseRoomCategory,
  roomTrendingScore,
  updateRoom,
} from '../rooms';
import { OwnerType, RoomStatus, RoomType, SpeakerPermission } from '../types';

beforeAll(connectDb);
afterEach(clearDb);
afterAll(disconnectDb);

const station = {
  profileOxyUserId: 'profile-1',
  stationName: 'Radio',
  officialSiteUrl: 'https://radio.example.org',
  streamUrl: 'https://stream.example.org/live.mp3',
  createdByOxyUserId: 'admin-1',
};

describe('radio stations', () => {
  it('are attached off, one per profile', async () => {
    const first = await insertRadioStation(station);
    expect(first?.enabled).toBe(false);
    expect(await insertRadioStation(station)).toBeUndefined();
  });

  it('cannot be enabled without termsCheckedAt, whatever the route does', async () => {
    const created = await insertRadioStation(station);
    if (!created) throw new Error('no station');
    await expect(updateRadioStation(created.id, { enabled: true })).rejects.toThrow();

    const withTerms = await updateRadioStation(created.id, {
      termsCheckedAt: new Date(),
      enabled: true,
    });
    expect(withTerms?.enabled).toBe(true);
  });

  it('cannot be enabled while an admin has it disabled', async () => {
    const created = await insertRadioStation({ ...station, termsCheckedAt: new Date() });
    if (!created) throw new Error('no station');
    await expect(
      updateRadioStation(created.id, { enabled: true, adminDisabledAt: new Date() }),
    ).rejects.toThrow();
  });

  it('keep a language that is a language code and a category that is a category', async () => {
    const created = await insertRadioStation(station);
    if (!created) throw new Error('no station');
    await expect(updateRadioStation(created.id, { language: 'Spanish' })).rejects.toThrow();
    await expect(
      updateRadioStation(created.id, { category: 'podcasts' as never }),
    ).rejects.toThrow();
  });
});

describe('removal requests', () => {
  it('queue oldest first, and are resolved once', async () => {
    const created = await insertRadioStation(station);
    if (!created) throw new Error('no station');
    const one = await insertRemovalRequest({ stationId: created.id, reason: 'first' });
    await insertRemovalRequest({ stationId: created.id, reason: 'second', contact: 'a@b.c' });

    expect((await listRemovalRequests('open', 10)).map((r) => r.reason)).toEqual([
      'first',
      'second',
    ]);
    expect((await resolveRemovalRequest(one.id, 'dismissed', 'admin-1'))?.status).toBe('dismissed');
    expect(await resolveRemovalRequest(one.id, 'disabled', 'admin-2')).toBeUndefined();
    expect((await listRemovalRequests('open', 10)).map((r) => r.reason)).toEqual(['second']);
  });
});

describe('room category and language', () => {
  const base = {
    ownerType: OwnerType.PROFILE,
    type: RoomType.TALK,
    status: RoomStatus.LIVE,
    participants: [] as string[],
    maxParticipants: 100,
    tags: [] as string[],
    speakerPermission: SpeakerPermission.INVITED,
  };

  async function room(
    title: string,
    host: string,
    fields: { category?: 'news' | 'music'; language?: string; listeners?: number } = {},
  ) {
    return createRoom({
      ...base,
      title,
      host,
      speakers: [host],
      participants: Array.from({ length: fields.listeners ?? 0 }, (_, i) => `${title}-${i}`),
      category: fields.category,
      language: fields.language,
    });
  }

  it('parse what a client sends', () => {
    expect(parseLanguageCode('es-MX')).toBe('es');
    expect(parseLanguageCode('EN')).toBe('en');
    expect(parseLanguageCode('fil_PH')).toBe('fil');
    expect(parseLanguageCode('xx-yy-zz-toolong')).toBe('xx');
    expect(parseLanguageCode('')).toBeUndefined();
    expect(parseLanguageCode('1')).toBeUndefined();
    expect(parseLanguageCode(7)).toBeUndefined();
    expect(parseRoomCategory('news')).toBe('news');
    expect(parseRoomCategory('Sports')).toBeUndefined();
    expect(parseRoomCategory(undefined)).toBeUndefined();
  });

  it('filter the listing by category and by language', async () => {
    await room('news-es', 'a', { category: 'news', language: 'es' });
    await room('music-es', 'b', { category: 'music', language: 'es' });
    await room('music-en', 'c', { category: 'music', language: 'en' });
    await room('untagged', 'd');

    const titles = async (options: Parameters<typeof listRooms>[0]) =>
      (await listRooms(options)).map((r) => r.title).sort();

    expect(await titles({ limit: 20, category: 'music' })).toEqual(['music-en', 'music-es']);
    expect(await titles({ limit: 20, language: 'es' })).toEqual(['music-es', 'news-es']);
    expect(await titles({ limit: 20, category: 'music', language: 'en' })).toEqual(['music-en']);
    expect(await titles({ limit: 20 })).toHaveLength(4);
  });

  it("boost a room in the viewer's language without hiding the others", async () => {
    // The English room is a little busier; the Spanish one wins only with the boost.
    await room('en', 'a', { language: 'en', listeners: 3 });
    await room('es', 'b', { language: 'es', listeners: 2 });
    await room('none', 'c', { listeners: 1 });
    const started = new Date();
    for (const r of await listRooms({ limit: 20 })) await updateRoom(r.id, { startedAt: started });

    const plain = await listRooms({ limit: 20, order: 'trending' });
    expect(plain.map((r) => r.title)).toEqual(['en', 'es', 'none']);

    const boosted = await listRooms({ limit: 20, order: 'trending', preferLanguage: 'es' });
    expect(boosted.map((r) => r.title)).toEqual(['es', 'en', 'none']);
  });

  it('leave the score alone without a preferred language', () => {
    expect(roomTrendingScore().queryChunks.length).toBeGreaterThan(0);
  });

  it("infer a host's default category from their latest categorised room", async () => {
    expect(await findLatestCategoryForHost('h')).toBeUndefined();
    await room('old', 'h', { category: 'news' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await room('new', 'h', { category: 'music' });
    await room('untagged', 'h');
    expect(await findLatestCategoryForHost('h')).toBe('music');
  });
});
