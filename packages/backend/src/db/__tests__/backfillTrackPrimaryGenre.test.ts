/**
 * Migration `0044_backfill_track_primary_genre`, run against real rows.
 *
 * The bug it repairs is a browse screen that is empty while the catalogue is
 * not: creator uploads wrote `metadata_genre[]` and never `genre`, which is the
 * column the genre cards read. A migration that silently matched nothing would
 * leave production exactly as broken as before, so the SQL FILE itself is what
 * runs here, against rows in every shape the column can hold.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from '@oxy.so/db';
import { clearDb, connectDb, disconnectDb } from '../../test/postgres';
import { getDb } from '../postgres';
import { catalogEntities, tracks } from '../schema/catalog';
import { primaryTrackGenre } from '../catalog/genres';

beforeAll(connectDb);
afterEach(clearDb);
afterAll(disconnectDb);

const MIGRATION = join(__dirname, '../../../drizzle/0044_backfill_track_primary_genre.sql');

async function seedTrack(values: { genre?: string | null; metadataGenre?: string[] | null }) {
  const db = getDb();
  const artistId = uuidv7();
  await db
    .insert(catalogEntities)
    .values({ id: artistId, type: 'artist', name: 'An Artist', nameKey: artistId, source: 'cc' });
  const id = uuidv7();
  await db.insert(tracks).values({
    id,
    title: 'A Track',
    artistId,
    artistName: 'An Artist',
    duration: 180,
    source: 'upload',
    status: 'ready',
    isExplicit: false,
    isAvailable: true,
    genre: values.genre ?? null,
    metadataGenre: values.metadataGenre ?? null,
  });
  return id;
}

async function genreOf(id: string): Promise<string | null | undefined> {
  const [row] = await getDb().select({ genre: tracks.genre }).from(tracks).where(eq(tracks.id, id));
  return row?.genre;
}

describe('0044_backfill_track_primary_genre', () => {
  it('files untagged-column tracks under their first non-blank genre tag, as primaryTrackGenre does', async () => {
    const tagged = await seedTrack({ metadataGenre: ['Latin Music', 'Pop'] });
    const padded = await seedTrack({ metadataGenre: ['', '  Folk  ', 'Pop'] });
    const emptyString = await seedTrack({ genre: '', metadataGenre: ['Jazz'] });

    await getDb().execute(sql.raw(readFileSync(MIGRATION, 'utf8')));

    expect(await genreOf(tagged)).toBe('Latin Music');
    expect(await genreOf(padded)).toBe('Folk');
    expect(await genreOf(emptyString)).toBe('Jazz');
    // The SQL and the function every write path uses must not disagree.
    expect(await genreOf(padded)).toBe(primaryTrackGenre(['', '  Folk  ', 'Pop']));
  });

  it('leaves a track with no usable tag off the genre cards, and never overwrites a genre', async () => {
    const noTags = await seedTrack({ metadataGenre: null });
    const emptyTags = await seedTrack({ metadataGenre: [] });
    const blankTags = await seedTrack({ metadataGenre: ['', '   '] });
    const alreadySet = await seedTrack({ genre: 'Rock', metadataGenre: ['Pop'] });

    await getDb().execute(sql.raw(readFileSync(MIGRATION, 'utf8')));

    expect(await genreOf(noTags)).toBeNull();
    expect(await genreOf(emptyTags)).toBeNull();
    expect(await genreOf(blankTags)).toBeNull();
    expect(await genreOf(alreadySet)).toBe('Rock');
  });
});
