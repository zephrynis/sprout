ALTER TYPE "public"."notification_type" ADD VALUE 'agent';--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_subject_check";--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "needs" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "agent_run_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_agent_run_id_agent_runs_id_fk" FOREIGN KEY ("agent_run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (case when "notifications"."pull_request_event_id" is null and "notifications"."agent_run_id" is null
        then "notifications"."issue_id" is not null and "notifications"."event_id" is not null
        else "notifications"."issue_id" is null and "notifications"."event_id" is null and num_nonnulls("notifications"."pull_request_event_id", "notifications"."agent_run_id") = 1
      end);