ALTER TABLE "instance_settings" ADD COLUMN "allow_public_projects" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "public_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "published_by_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_published_by_id_users_id_fk" FOREIGN KEY ("published_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issues_project_id_index" ON "issues" USING btree ("project_id");