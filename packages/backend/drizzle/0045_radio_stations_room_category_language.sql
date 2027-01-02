-- oxy:deploy-phase=pre
-- oxy:lock-review=rooms is a small table (a few thousand rows at most, not in the hot-table list) and the new rooms.radio_station_id is NULL on every existing row, so the in-place foreign-key and CHECK validation scans it once in milliseconds; a NOT VALID + VALIDATE split would add a second migration for no lock that matters.
--
-- Radio stations and Live Room category/language. Purely additive: a new table,
-- three nullable rooms columns, their indexes and CHECKs. The previous image
-- never reads them, so this applies before the new image starts.
CREATE TABLE "radio_stations" (
	"id" text PRIMARY KEY NOT NULL,
	"profile_oxy_user_id" text NOT NULL,
	"claimed_by_oxy_user_id" text,
	"station_name" text NOT NULL,
	"official_site_url" text NOT NULL,
	"stream_url" text NOT NULL,
	"licence_name" text,
	"licence_url" text,
	"category" text,
	"language" text,
	"enabled" boolean DEFAULT false NOT NULL,
	"terms_checked_at" timestamp with time zone,
	"admin_disabled_at" timestamp with time zone,
	"created_by_oxy_user_id" text NOT NULL,
	"last_error_at" timestamp with time zone,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "radio_stations_profile_oxy_user_id_key" UNIQUE("profile_oxy_user_id"),
	CONSTRAINT "radio_stations_category_check" CHECK ("radio_stations"."category" is null or "radio_stations"."category" in ('news', 'music', 'talk', 'sports', 'culture', 'education', 'technology', 'business', 'entertainment', 'lifestyle', 'other')),
	CONSTRAINT "radio_stations_language_check" CHECK ("radio_stations"."language" is null or "radio_stations"."language" ~ '^[a-z]{2,3}$'),
	CONSTRAINT "radio_stations_enabled_needs_terms_check" CHECK ("radio_stations"."enabled" = false or ("radio_stations"."terms_checked_at" is not null and "radio_stations"."admin_disabled_at" is null)),
	CONSTRAINT "radio_stations_station_name_length_check" CHECK (char_length("radio_stations"."station_name") between 1 and 120),
	CONSTRAINT "radio_stations_urls_length_check" CHECK (char_length("radio_stations"."official_site_url") <= 2048 and char_length("radio_stations"."stream_url") <= 2048),
	CONSTRAINT "radio_stations_licence_check" CHECK (("radio_stations"."licence_name" is null) = ("radio_stations"."licence_url" is null) and ("radio_stations"."licence_name" is null or (char_length("radio_stations"."licence_name") between 1 and 120 and char_length("radio_stations"."licence_url") <= 2048))),
	CONSTRAINT "radio_stations_failure_count_check" CHECK ("radio_stations"."failure_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "rooms" ADD COLUMN "radio_station_id" text;--> statement-breakpoint
CREATE INDEX "radio_stations_enabled_idx" ON "radio_stations" USING btree ("enabled") WHERE "radio_stations"."enabled" = true;--> statement-breakpoint
CREATE INDEX "radio_stations_claimed_by_idx" ON "radio_stations" USING btree ("claimed_by_oxy_user_id") WHERE "radio_stations"."claimed_by_oxy_user_id" is not null;--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_radio_station_id_radio_stations_id_fk" FOREIGN KEY ("radio_station_id") REFERENCES "public"."radio_stations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rooms_category_status_created_at_idx" ON "rooms" USING btree ("category","status","created_at" DESC NULLS LAST) WHERE "rooms"."archived" = false and "rooms"."category" is not null;--> statement-breakpoint
CREATE INDEX "rooms_radio_station_id_idx" ON "rooms" USING btree ("radio_station_id");--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_category_check" CHECK ("rooms"."category" is null or "rooms"."category" in ('news', 'music', 'talk', 'sports', 'culture', 'education', 'technology', 'business', 'entertainment', 'lifestyle', 'other'));--> statement-breakpoint
ALTER TABLE "rooms" ADD CONSTRAINT "rooms_language_check" CHECK ("rooms"."language" is null or "rooms"."language" ~ '^[a-z]{2,3}$');