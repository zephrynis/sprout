ALTER TABLE "issue_events" ADD COLUMN "pull_request_id" uuid;--> statement-breakpoint
ALTER TABLE "pull_request_issues" ADD COLUMN "closes" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "close_on_merge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_events_pull_request_id_index" ON "issue_events" USING btree ("pull_request_id");--> statement-breakpoint
-- Reading the open ones again finds out what they close. In a while, so that the previous version does not do it.
INSERT INTO "sync_jobs" ("repository_id", "number", "run_at") SELECT "repository_id", "number", now() + interval '5 minutes' FROM "pull_requests" WHERE "state" IN ('open', 'draft') ON CONFLICT DO NOTHING;
