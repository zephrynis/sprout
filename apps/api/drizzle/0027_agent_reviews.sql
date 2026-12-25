CREATE TABLE "agent_reviews" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"number" integer NOT NULL,
	"is_automatic" boolean DEFAULT false NOT NULL,
	"head_sha" text,
	"places" jsonb,
	"verdict" text,
	"findings" integer,
	"posting" text,
	"host_review_id" text
);
--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "kind" text DEFAULT 'work' NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD COLUMN "reviews_drafts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_settings" ADD COLUMN "review_drafts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_reviews" ADD CONSTRAINT "agent_reviews_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;