-- oxy:deploy-phase=pre
-- oxy:lock-review=radio_stations is a table of a few dozen rows and the new playback column is NULL on every existing one, so the in-place CHECK validation scans it once in milliseconds.
--
-- How a radio station's audio reaches a listener (direct, ingress or relay); null lets the stream URL decide.
ALTER TABLE "radio_stations" ADD COLUMN "playback" text;--> statement-breakpoint
ALTER TABLE "radio_stations" ADD CONSTRAINT "radio_stations_playback_check" CHECK ("radio_stations"."playback" is null or "radio_stations"."playback" in ('direct', 'ingress', 'relay'));