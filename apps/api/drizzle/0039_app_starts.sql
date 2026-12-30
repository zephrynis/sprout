CREATE TABLE "agent_run_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"wanted" jsonb NOT NULL,
	"fingerprint" text NOT NULL,
	"confirmation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD COLUMN "may_start_runs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_grants" ADD COLUMN "may_start_runs" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_run_previews" ADD CONSTRAINT "agent_run_previews_grant_id_oauth_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_previews_grant_id_index" ON "agent_run_previews" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "agent_run_previews_expires_at_index" ON "agent_run_previews" USING btree ("expires_at");