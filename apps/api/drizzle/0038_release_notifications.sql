ALTER TYPE "public"."notification_type" ADD VALUE 'release';--> statement-breakpoint
CREATE TABLE "releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" text NOT NULL,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "releases_version_unique" UNIQUE("version")
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "check_for_releases" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "instance_settings" ADD COLUMN "releases_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "release_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_release_id_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."releases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (case when "notifications"."pull_request_event_id" is null and "notifications"."agent_run_id" is null and "notifications"."release_id" is null
        then "notifications"."issue_id" is not null and "notifications"."event_id" is not null
        else "notifications"."issue_id" is null and "notifications"."event_id" is null and num_nonnulls("notifications"."pull_request_event_id", "notifications"."agent_run_id", "notifications"."release_id") = 1
      end);