ALTER TABLE "agent_run_branches" ADD COLUMN "pull_attempt" text;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD COLUMN "below" text;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD COLUMN "settled_by_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD COLUMN "settled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "committer_email" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "warnings" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD CONSTRAINT "agent_run_pushes_settled_by_id_users_id_fk" FOREIGN KEY ("settled_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;