ALTER TABLE "agent_run_repositories" ADD COLUMN "opening" text;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "offered" jsonb DEFAULT '[]'::jsonb NOT NULL;