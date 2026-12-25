ALTER TABLE "agent_runs" ADD COLUMN "issue_answers" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_events" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_events" ADD COLUMN "agent_request_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_events" ADD CONSTRAINT "issue_events_agentRunId_agentRequestId_unique" UNIQUE("agent_run_id","agent_request_id");