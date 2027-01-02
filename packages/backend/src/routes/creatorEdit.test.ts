import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import express from 'express';
import type { Server } from 'http';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { and, count, eq } from 'drizzle-orm';
import { uuidv7 } from '@oxy.so/db';
import { normalizeNameKey } from '@syra/shared-types';
import { clearDb, connectDb, disconnectDb } from '../test/postgres';
import { getDb } from '../db/postgres';
import { albums, catalogEntities, imageAssets, tracks } from '../db/schema/catalog';
import { episodes as episodesTable, podcasts } from '../db/schema/podcasts';
import {
  countAlbumsWithPlayableTracks,
  findOneAlbumWithPlayableTracks,
} from '../db/catalog/containers';
import { playableTrackFilter } from '../db/catalog/visibility';
import tracksRoutes from './tracks.routes';
import albumsRoutes from './albums.routes';
import artistsAuthRoutes from './artists.auth.routes';
import podcastsRoutes from './podcasts.routes';
import episodesRoutes from './episodes.routes';
import searchRoutes from './search';

/**
 * Creator edit verbs: the happy path, the ownership rejection, and the mass-assignment
 * guard for each entity. The ownership tests are the important half — every handler
 * resolves the owner from the authenticated user plus the STORED document, so a caller
 * must not be able to edit someone else's catalog by knowing its id.
 */

const OWNER_ID = 'oxy-owner-1';
const INTRUDER_ID = 'oxy-intruder-2';

/**
 * This file spans TWO verticals — the music surface (artist, tracks, albums)
 * and podcasts/episodes — both on Postgres. Ownership resolves through
 * `db/catalog/ownership.ts`, so the ids here are plain `generatedId()`s like
 * every other fixture.
 */
beforeAll(async () => {
  await connectDb();
});
afterEach(async () => {
  await clearDb();
});
afterAll(async () => {
  await disconnectDb();
});

/** The owner's artist row, read back for the assertions. */
async function readOwnedArtist(ownerOxyUserId: string) {
  const [row] = await getDb()
    .select()
    .from(catalogEntities)
    .where(eq(catalogEntities.ownerOxyUserId, ownerOxyUserId))
    .limit(1);
  return row;
}

/** Serve `router` on an ephemeral port authenticated as `userId`. */
async function withRouter(
  mountPath: string,
  router: express.Router,
  userId: string,
  exercise: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as AuthRequest).user = { id: userId };
    next();
  });
  app.use(mountPath, router);

  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, () => resolve(listening));
  });

  try {
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('expected the test server to bind a TCP port');
    }
    await exercise(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function patch(url: string, body: Record<string, unknown>): Promise<globalThis.Response> {
  return fetch(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** A stored image asset, because `albums.cover_art_id` is a NOT NULL foreign key. */
async function seedCoverArt(): Promise<string> {
  const id = uuidv7();
  await getDb()
    .insert(imageAssets)
    .values({
      id,
      oxyFileId: `covers/${id}.jpg`,
      filename: 'cover.jpg',
      contentType: 'image/jpeg',
      byteSize: 1000,
      ownerType: 'album',
    });
  return id;
}

/** Read a track back, by id. */
async function readTrack(trackId: string) {
  const [row] = await getDb().select().from(tracks).where(eq(tracks.id, trackId)).limit(1);
  return row;
}

/** How many of an artist's tracks the catalog would list. */
async function countPlayableTracksOf(artistId: string): Promise<number> {
  const [row] = await getDb()
    .select({ total: count() })
    .from(tracks)
    .where(and(playableTrackFilter(), eq(tracks.artistId, artistId)));
  return row?.total ?? 0;
}

/** Read an album back, by id. */
async function readAlbum(albumId: string) {
  const [row] = await getDb().select().from(albums).where(eq(albums.id, albumId)).limit(1);
  return row;
}

/** An artist profile owned by OWNER_ID, plus a track and album hanging off it. */
async function seedOwnedCatalog() {
  const name = `The Owner ${uuidv7()}`;

  const [artist] = await getDb()
    .insert(catalogEntities)
    .values({
      type: 'artist',
      name,
      nameKey: normalizeNameKey(name),
      source: 'upload',
      ownerOxyUserId: OWNER_ID,
    })
    .returning({ id: catalogEntities.id });
  if (!artist) throw new Error('seedOwnedCatalog: artist insert returned no row');
  const artistId = artist.id;

  const [track] = await getDb()
    .insert(tracks)
    .values({
      title: 'Original Title',
      artistId,
      artistName: 'The Owner',
      duration: 180,
      source: 'upload',
    })
    .returning({ id: tracks.id });
  if (!track) throw new Error('seedOwnedCatalog: track insert returned no row');

  const [album] = await getDb()
    .insert(albums)
    .values({
      title: 'Original Album',
      artistId,
      artistName: 'The Owner',
      releaseDate: '2026-01-01',
      coverArtId: await seedCoverArt(),
    })
    .returning({ id: albums.id });
  if (!album) throw new Error('seedOwnedCatalog: album insert returned no row');

  return { artistId, track, album };
}

describe('PATCH /api/tracks/:id', () => {
  it('lets the owner edit the title', async () => {
    const { track } = await seedOwnedCatalog();

    await withRouter('/api/tracks', tracksRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        title: 'Corrected Title',
      });

      expect(response.status).toBe(200);
      const stored = await readTrack(track.id);
      expect(stored?.title).toBe('Corrected Title');
    });
  });

  it('re-files the track under the first genre tag, so browse follows the edit', async () => {
    const { track } = await seedOwnedCatalog();

    await withRouter('/api/tracks', tracksRoutes, OWNER_ID, async (baseUrl) => {
      const tagged = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        metadata: { genre: ['  Latin Music ', 'Pop'] },
      });
      expect(tagged.status).toBe(200);
      const afterTag = await readTrack(track.id);
      expect(afterTag?.metadataGenre).toEqual(['  Latin Music ', 'Pop']);
      expect(afterTag?.genre).toBe('Latin Music');

      const cleared = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        metadata: { genre: [] },
      });
      expect(cleared.status).toBe(200);
      expect((await readTrack(track.id))?.genre).toBeNull();
    });
  });

  it('rejects a non-owner with 403 and leaves the track unchanged', async () => {
    const { track } = await seedOwnedCatalog();

    await withRouter('/api/tracks', tracksRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        title: 'Hijacked Title',
      });

      expect(response.status).toBe(403);
      const stored = await readTrack(track.id);
      expect(stored?.title).toBe('Original Title');
    });
  });

  it('ignores fields outside the update whitelist', async () => {
    const { track, artistId } = await seedOwnedCatalog();

    await withRouter('/api/tracks', tracksRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        title: 'Corrected Title',
        artistId: 'some-other-artist',
        playCount: 999999,
        copyrightRemoved: true,
      });

      expect(response.status).toBe(200);
      const stored = await readTrack(track.id);
      expect(stored?.title).toBe('Corrected Title');
      // Reassigning ownership, inflating stats, or clearing a takedown must not be
      // reachable through the edit endpoint.
      expect(stored?.artistId).toBe(artistId);
      expect(stored?.playCount).not.toBe(999999);
      expect(stored?.copyrightRemoved).not.toBe(true);
    });
  });

  it('lets the owner unpublish via isAvailable', async () => {
    const { track } = await seedOwnedCatalog();

    await withRouter('/api/tracks', tracksRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/tracks/${track.id}`, {
        isAvailable: false,
      });

      expect(response.status).toBe(200);
      const stored = await readTrack(track.id);
      expect(stored?.isAvailable).toBe(false);
      // Unpublishing is NOT a takedown: the copyright fields stay untouched.
      expect(stored?.copyrightRemoved).not.toBe(true);
      expect(stored?.removedAt).toBeNull();
    });
  });
});

describe('PATCH /api/albums/:id', () => {
  it('lets the owner edit the title', async () => {
    const { album } = await seedOwnedCatalog();

    await withRouter('/api/albums', albumsRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/albums/${album.id}`, {
        title: 'Corrected Album',
      });

      expect(response.status).toBe(200);
      const stored = await readAlbum(album.id);
      expect(stored?.title).toBe('Corrected Album');
    });
  });

  it('rejects a non-owner with 403 and leaves the album unchanged', async () => {
    const { album } = await seedOwnedCatalog();

    await withRouter('/api/albums', albumsRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/albums/${album.id}`, {
        title: 'Hijacked Album',
      });

      expect(response.status).toBe(403);
      const stored = await readAlbum(album.id);
      expect(stored?.title).toBe('Original Album');
    });
  });
});

describe('album unpublish (container-only)', () => {
  it('hides the album from listings while its tracks stay individually discoverable', async () => {
    const { album, artistId, track } = await seedOwnedCatalog();
    await getDb().update(tracks).set({ albumId: album.id }).where(eq(tracks.id, track.id));

    expect(await countAlbumsWithPlayableTracks(eq(albums.artistId, artistId))).toBe(1);

    await withRouter('/api/albums', albumsRoutes, OWNER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/albums/${album.id}/unpublish`, {
        method: 'POST',
      });
      expect(response.status).toBe(200);
    });

    // The container is gone from listings...
    expect(await countAlbumsWithPlayableTracks(eq(albums.artistId, artistId))).toBe(0);
    expect(await findOneAlbumWithPlayableTracks(album.id)).toBeNull();

    // ...but the track itself is untouched and still individually playable. This is the
    // whole point of option B: retiring an album must not silently retire its songs.
    const storedTrack = await readTrack(track.id);
    expect(storedTrack?.isAvailable).not.toBe(false);
    expect(await countPlayableTracksOf(artistId)).toBe(1);
  });

  it('republishes losslessly', async () => {
    const { album, artistId, track } = await seedOwnedCatalog();
    await getDb().update(tracks).set({ albumId: album.id }).where(eq(tracks.id, track.id));

    await withRouter('/api/albums', albumsRoutes, OWNER_ID, async (baseUrl) => {
      const albumUrl = `${baseUrl}/api/albums/${album.id}`;
      await fetch(`${albumUrl}/unpublish`, { method: 'POST' });
      expect((await fetch(`${albumUrl}/publish`, { method: 'POST' })).status).toBe(200);
    });

    expect(await countAlbumsWithPlayableTracks(eq(albums.artistId, artistId))).toBe(1);
    expect((await readAlbum(album.id))?.title).toBe('Original Album');
  });

  it('rejects a non-owner unpublishing an album', async () => {
    const { album } = await seedOwnedCatalog();

    await withRouter('/api/albums', albumsRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/albums/${album.id}/unpublish`, {
        method: 'POST',
      });

      expect(response.status).toBe(403);
      expect((await readAlbum(album.id))?.isAvailable).not.toBe(false);
    });
  });

  /**
   * An album with NO `isAvailable` value is unrepresentable — `albums.is_available`
   * is `NOT NULL DEFAULT true`. What is worth pinning is that an album written
   * WITHOUT the field counts as available and needs no backfill: the column
   * default is what supplies it, and dropping the default would fail this.
   */
  it('an album inserted without isAvailable is available, no backfill needed', async () => {
    const { album, artistId, track } = await seedOwnedCatalog();
    await getDb().update(tracks).set({ albumId: album.id }).where(eq(tracks.id, track.id));

    // The seed never names `isAvailable`; the stored row carries the default.
    expect((await readAlbum(album.id))?.isAvailable).toBe(true);
    expect(await countAlbumsWithPlayableTracks(eq(albums.artistId, artistId))).toBe(1);
  });
});

describe('PATCH /api/artists/me', () => {
  it('lets the owner edit their bio', async () => {
    await seedOwnedCatalog();

    await withRouter('/api/artists', artistsAuthRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/artists/me`, { bio: 'A new bio.' });

      expect(response.status).toBe(200);
      const stored = await readOwnedArtist(OWNER_ID);
      expect(stored?.bio).toBe('A new bio.');
    });
  });

  it('never lets a creator self-verify', async () => {
    await seedOwnedCatalog();

    await withRouter('/api/artists', artistsAuthRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/artists/me`, {
        bio: 'A new bio.',
        verified: true,
      });

      expect(response.status).toBe(200);
      const stored = await readOwnedArtist(OWNER_ID);
      expect(stored?.bio).toBe('A new bio.');
      // `verified` is a platform-granted badge and is stripped from the payload.
      expect(stored?.verified).not.toBe(true);
    });
  });

  it('does not touch another creator profile when the caller has none', async () => {
    await seedOwnedCatalog();

    await withRouter('/api/artists', artistsAuthRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/artists/me`, { bio: 'Hijacked bio.' });

      expect(response.status).toBe(404);
      const stored = await readOwnedArtist(OWNER_ID);
      expect(stored?.bio).toBeNull();
    });
  });
});

/**
 * The STORED rows, read straight from the tables.
 *
 * Not the access-controlled readers (`findPodcastForViewer`,
 * `findPodcastForOwner`, `findEpisodeById`): several assertions below are about
 * states an access-controlled read is SUPPOSED to hide — `unavailable`,
 * `removed` — so reading through the guard could not tell "the write happened"
 * from "the guard let me see it".
 */
async function readShow(id: string) {
  const [row] = await getDb().select().from(podcasts).where(eq(podcasts.id, id)).limit(1);
  return row;
}

async function readEpisode(id: string) {
  const [row] = await getDb().select().from(episodesTable).where(eq(episodesTable.id, id)).limit(1);
  return row;
}

/** A show row; returns its id. */
async function insertShow(values: {
  title: string;
  source: 'rss' | 'syra';
  ownerOxyUserId?: string;
  status?: 'active' | 'unavailable' | 'removed';
}): Promise<string> {
  const [row] = await getDb().insert(podcasts).values(values).returning({ id: podcasts.id });
  if (!row) throw new Error('insertShow: insert returned no row');
  return row.id;
}

/** An episode row on `podcastId`; returns its id. */
async function insertEpisodeRow(values: {
  podcastId: string;
  podcastTitle: string;
  guid: string;
  title: string;
  source: 'rss' | 'syra';
  status?: 'ready' | 'processing' | 'failed' | 'unavailable';
  pubDate: Date;
}): Promise<string> {
  const [row] = await getDb()
    .insert(episodesTable)
    .values(values)
    .returning({ id: episodesTable.id });
  if (!row) throw new Error('insertEpisodeRow: insert returned no row');
  return row.id;
}

describe('PATCH /api/podcasts/:id and /api/episodes/:id', () => {
  async function seedOwnedShow() {
    const podcastId = await insertShow({
      title: 'Original Show',
      source: 'syra',
      ownerOxyUserId: OWNER_ID,
    });
    const episodeId = await insertEpisodeRow({
      podcastId,
      podcastTitle: 'Original Show',
      guid: 'episode-guid-1',
      title: 'Original Episode',
      source: 'syra',
      pubDate: new Date('2026-01-01'),
    });
    return { podcastId, episodeId };
  }

  it('lets the owner edit a Syra-hosted show', async () => {
    const { podcastId } = await seedOwnedShow();

    await withRouter('/api/podcasts', podcastsRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/podcasts/${podcastId}`, {
        title: 'Corrected Show',
      });

      expect(response.status).toBe(200);
      expect((await readShow(podcastId))?.title).toBe('Corrected Show');
    });
  });

  it('rejects a non-owner editing a show with 403', async () => {
    const { podcastId } = await seedOwnedShow();

    await withRouter('/api/podcasts', podcastsRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/podcasts/${podcastId}`, {
        title: 'Hijacked Show',
      });

      expect(response.status).toBe(403);
      expect((await readShow(podcastId))?.title).toBe('Original Show');
    });
  });

  it('rejects editing an RSS-mirrored show even by its owner field', async () => {
    const podcastId = await insertShow({
      title: 'Mirrored Show',
      source: 'rss',
      ownerOxyUserId: OWNER_ID,
    });

    await withRouter('/api/podcasts', podcastsRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/podcasts/${podcastId}`, {
        title: 'Edited Mirror',
      });

      // An RSS mirror is overwritten by the next feed refresh, so edits are refused
      // rather than silently lost.
      expect(response.status).toBe(403);
      expect((await readShow(podcastId))?.title).toBe('Mirrored Show');
    });
  });

  it('lets the owner edit an episode', async () => {
    const { episodeId } = await seedOwnedShow();

    await withRouter('/api/episodes', episodesRoutes, OWNER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/episodes/${episodeId}`, {
        title: 'Corrected Episode',
      });

      expect(response.status).toBe(200);
      expect((await readEpisode(episodeId))?.title).toBe('Corrected Episode');
    });
  });

  it('rejects a non-owner editing an episode with 403', async () => {
    const { episodeId } = await seedOwnedShow();

    await withRouter('/api/episodes', episodesRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await patch(`${baseUrl}/api/episodes/${episodeId}`, {
        title: 'Hijacked Episode',
      });

      expect(response.status).toBe(403);
      expect((await readEpisode(episodeId))?.title).toBe('Original Episode');
    });
  });

  it('lets the owner unpublish and republish a show without data loss', async () => {
    const { podcastId, episodeId } = await seedOwnedShow();
    const podcastUrl = `/api/podcasts/${podcastId}`;

    await withRouter('/api/podcasts', podcastsRoutes, OWNER_ID, async (baseUrl) => {
      expect((await fetch(`${baseUrl}${podcastUrl}/unpublish`, { method: 'POST' })).status).toBe(
        200,
      );

      const hidden = await readShow(podcastId);
      expect(hidden?.status).toBe('unavailable');
      // Soft: the show and its episodes survive, so republishing is lossless.
      expect(hidden?.title).toBe('Original Show');
      const remaining = await getDb()
        .select({ id: episodesTable.id })
        .from(episodesTable)
        .where(eq(episodesTable.podcastId, podcastId));
      expect(remaining).toHaveLength(1);
      // Deliberately does NOT cascade — a directly-linked episode keeps resolving.
      expect((await readEpisode(episodeId))?.status).not.toBe('unavailable');

      expect((await fetch(`${baseUrl}${podcastUrl}/publish`, { method: 'POST' })).status).toBe(200);
      expect((await readShow(podcastId))?.status).toBe('active');
    });
  });

  it('rejects a non-owner unpublishing a show and leaves it active', async () => {
    const { podcastId } = await seedOwnedShow();

    await withRouter('/api/podcasts', podcastsRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/podcasts/${podcastId}/unpublish`, {
        method: 'POST',
      });

      expect(response.status).toBe(403);
      expect((await readShow(podcastId))?.status).toBe('active');
    });
  });

  it('refuses to republish a platform-removed show', async () => {
    const podcastId = await insertShow({
      title: 'Taken Down',
      source: 'syra',
      ownerOxyUserId: OWNER_ID,
      status: 'removed',
    });

    await withRouter('/api/podcasts', podcastsRoutes, OWNER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/podcasts/${podcastId}/publish`, {
        method: 'POST',
      });

      // A takedown is not creator-reversible.
      expect(response.status).toBe(409);
      expect((await readShow(podcastId))?.status).toBe('removed');
    });
  });

  it('lets the owner unpublish and republish a single episode', async () => {
    const { episodeId } = await seedOwnedShow();
    const episodeUrl = `/api/episodes/${episodeId}`;

    await withRouter('/api/episodes', episodesRoutes, OWNER_ID, async (baseUrl) => {
      expect((await fetch(`${baseUrl}${episodeUrl}/unpublish`, { method: 'POST' })).status).toBe(
        200,
      );
      expect((await readEpisode(episodeId))?.status).toBe('unavailable');

      expect((await fetch(`${baseUrl}${episodeUrl}/publish`, { method: 'POST' })).status).toBe(200);
      const restored = await readEpisode(episodeId);
      expect(restored?.status).toBe('ready');
      expect(restored?.title).toBe('Original Episode');
    });
  });

  it('rejects a non-owner unpublishing an episode', async () => {
    const { episodeId } = await seedOwnedShow();

    await withRouter('/api/episodes', episodesRoutes, INTRUDER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/episodes/${episodeId}/unpublish`, {
        method: 'POST',
      });

      expect(response.status).toBe(403);
      expect((await readEpisode(episodeId))?.status).not.toBe('unavailable');
    });
  });
});

describe('episode discovery follows the show', () => {
  async function seedShowWithEpisode(status: 'active' | 'unavailable') {
    const podcastId = await insertShow({
      title: 'Discoverable Show',
      source: 'syra',
      ownerOxyUserId: OWNER_ID,
      status,
    });
    const episodeId = await insertEpisodeRow({
      podcastId,
      podcastTitle: 'Discoverable Show',
      guid: 'discovery-guid-1',
      title: 'Findable Episode',
      source: 'syra',
      status: 'ready',
      pubDate: new Date('2026-01-01'),
    });
    return { podcastId, episodeId };
  }

  it('surfaces an episode of an active show in search', async () => {
    await seedShowWithEpisode('active');

    await withRouter('/api/search', searchRoutes, OWNER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/search?q=Findable&category=episodes`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Findable Episode');
    });
  });

  it('drops that episode from search once the show is unpublished', async () => {
    await seedShowWithEpisode('unavailable');

    await withRouter('/api/search', searchRoutes, OWNER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/search?q=Findable&category=episodes`);
      expect(response.status).toBe(200);
      // A hidden show whose episodes still appear in search reads as a bug.
      expect(await response.text()).not.toContain('Findable Episode');
    });
  });

  it('keeps a direct episode link working for a hidden show', async () => {
    const { episodeId } = await seedShowWithEpisode('unavailable');

    await withRouter('/api/episodes', episodesRoutes, OWNER_ID, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/episodes/${episodeId}`);

      // Discovery follows the show; addressability does not. A saved link must not die.
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('Findable Episode');
    });
  });
});
