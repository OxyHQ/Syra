-- oxy:deploy-phase=post
--
-- File every track under its first genre tag.
--
-- `tracks.genre` is the single value `/browse`, `/browse/genres/:genre/tracks`,
-- the genre radio and the taste signals read, but the upload and edit paths only
-- ever wrote `metadata_genre[]`, so it stayed null for every creator-uploaded
-- track and `/browse` rendered "No music here yet" next to a full home page. The
-- write paths now store `primaryTrackGenre(tags)` in `genre`; this fills the
-- rows written before that.
--
-- `post`, because the image this rollout replaces still inserts tracks without
-- `genre`: the backfill must run after it has drained, or it would miss the
-- tracks uploaded in between. Data only, and it touches nothing that already has
-- a genre.
UPDATE "tracks"
SET "genre" = (
	SELECT btrim(tag.name)
	FROM unnest("tracks"."metadata_genre") WITH ORDINALITY AS tag(name, position)
	WHERE btrim(tag.name) <> ''
	ORDER BY tag.position
	LIMIT 1
)
WHERE ("genre" IS NULL OR "genre" = '')
	AND "metadata_genre" IS NOT NULL;
