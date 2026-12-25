ALTER TABLE "agent_runs" ADD COLUMN "offered_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "issue_answers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_events" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_events" ADD COLUMN "agent_request_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_agentRunId_agentRequestId_unique" UNIQUE("agent_run_id","agent_request_id");--> statement-breakpoint
-- 0025 did not retain offer visibility. Even single-repo runs (offered = [])
-- can have their queued visibility overwritten at fetch. No legacy run or
-- follow-up has a reliable record of the original prompt's public status.
UPDATE agent_runs SET offered_private = true;
