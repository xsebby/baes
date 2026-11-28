CREATE TYPE "public"."lyrics_source" AS ENUM('lrclib', 'manual', 'none');--> statement-breakpoint
CREATE TABLE "lyrics" (
	"track_id" uuid PRIMARY KEY NOT NULL,
	"synced" text,
	"plain" text,
	"source" "lyrics_source" NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lyrics" ADD CONSTRAINT "lyrics_track_id_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."tracks"("id") ON DELETE cascade ON UPDATE no action;