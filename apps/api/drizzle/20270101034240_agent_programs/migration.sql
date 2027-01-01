ALTER TABLE "agent_runs" ADD COLUMN "agent" text DEFAULT 'claude' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "model" text;