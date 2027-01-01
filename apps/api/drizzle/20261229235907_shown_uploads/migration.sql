ALTER TABLE "uploads" ADD COLUMN "workspace_id" uuid;--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "is_kept" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "uploads_issue_id_index" ON "uploads" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "uploads_unused_index" ON "uploads" USING btree ("created_at") WHERE not "uploads"."is_kept";