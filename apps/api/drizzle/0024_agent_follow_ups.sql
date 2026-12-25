ALTER TABLE "agent_run_branches" ADD COLUMN "taken_over" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_run_branches" ADD COLUMN "start_sha" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "follows_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "follows_pull_number" integer;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_follows_id_agent_runs_id_fk" FOREIGN KEY ("follows_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;