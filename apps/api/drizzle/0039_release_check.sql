ALTER TABLE "instance_settings" ADD COLUMN "check_for_releases" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "releases_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "latest_release" text;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "latest_release_is_news" boolean DEFAULT false NOT NULL;