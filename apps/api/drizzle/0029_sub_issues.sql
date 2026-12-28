ALTER TYPE "public"."issue_event_type" ADD VALUE 'parent_set';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'parent_removed';--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_parent_id_issues_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_parent_id_index" ON "issues" USING btree ("parent_id");