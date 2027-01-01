CREATE TABLE "agent_runs_at_runner" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "agent_runs_at_runner_due_at_index" ON "agent_runs_at_runner" USING btree ("due_at");--> statement-breakpoint
INSERT INTO "agent_runs_at_runner" ("run_id") SELECT "id" FROM "agent_runs" WHERE "state" IN ('preparing', 'working') OR "remove_at" IS NOT NULL;