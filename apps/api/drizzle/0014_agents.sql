CREATE TYPE "public"."agent_run_state" AS ENUM('queued', 'preparing', 'working', 'done', 'failed', 'stopped', 'timed_out');--> statement-breakpoint
CREATE TABLE "agent_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"volume_id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"status" text DEFAULT 'disconnected' NOT NULL,
	"kind" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_accounts_volumeId_unique" UNIQUE("volume_id"),
	CONSTRAINT "agent_accounts_userId_provider_unique" UNIQUE("user_id","provider")
);
--> statement-breakpoint
CREATE TABLE "agent_excluded_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"host_id" text NOT NULL,
	"name" text NOT NULL,
	"excluded_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_excluded_repositories_workspaceId_integrationId_hostId_unique" UNIQUE("workspace_id","integration_id","host_id")
);
--> statement-breakpoint
CREATE TABLE "agent_run_branches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_repository_id" uuid NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid,
	"pushed_sha" text,
	"changed_by_others" boolean DEFAULT false NOT NULL,
	"pull_request_id" uuid,
	"pull_request_number" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_branches_runRepositoryId_name_unique" UNIQUE("run_repository_id","name")
);
--> statement-breakpoint
CREATE TABLE "agent_run_events" (
	"run_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_events_run_id_sequence_pk" PRIMARY KEY("run_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "agent_run_pushes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"branch_id" uuid,
	"repository_name" text NOT NULL,
	"branch_name" text NOT NULL,
	"publish_request_id" text NOT NULL,
	"before_sha" text,
	"after_sha" text,
	"rewritten" boolean DEFAULT false NOT NULL,
	"result" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent_run_repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"repository_id" uuid,
	"integration_id" uuid,
	"host_id" text NOT NULL,
	"name" text NOT NULL,
	"access" text NOT NULL,
	"visibility" text NOT NULL,
	"base_branch" text NOT NULL,
	"base_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_run_repositories_runId_integrationId_hostId_unique" UNIQUE("run_id","integration_id","host_id")
);
--> statement-breakpoint
CREATE TABLE "agent_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"issue_id" uuid,
	"issue_key" text NOT NULL,
	"starter_id" uuid,
	"connection_id" uuid,
	"account_id" uuid,
	"state" "agent_run_state" DEFAULT 'queued' NOT NULL,
	"stage" text,
	"input" text NOT NULL,
	"branch_prefix" text NOT NULL,
	"opened_private_at" timestamp with time zone,
	"push_until" timestamp with time zone,
	"limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"end_reason" text,
	"request_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "agent_runs_starterId_requestId_unique" UNIQUE("starter_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "agent_settings" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"tools_image" text,
	"allowed_hosts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"branch_prefix" text DEFAULT 'sprout' NOT NULL,
	"allow_private_to_public" boolean DEFAULT false NOT NULL,
	"allow_workflow_changes" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_accounts" ADD CONSTRAINT "agent_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_excluded_repositories" ADD CONSTRAINT "agent_excluded_repositories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_excluded_repositories" ADD CONSTRAINT "agent_excluded_repositories_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_excluded_repositories" ADD CONSTRAINT "agent_excluded_repositories_excluded_by_id_users_id_fk" FOREIGN KEY ("excluded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_branches" ADD CONSTRAINT "agent_run_branches_run_repository_id_agent_run_repositories_id_fk" FOREIGN KEY ("run_repository_id") REFERENCES "public"."agent_run_repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_branches" ADD CONSTRAINT "agent_run_branches_parent_id_agent_run_branches_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."agent_run_branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_branches" ADD CONSTRAINT "agent_run_branches_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_events" ADD CONSTRAINT "agent_run_events_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD CONSTRAINT "agent_run_pushes_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_pushes" ADD CONSTRAINT "agent_run_pushes_branch_id_agent_run_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."agent_run_branches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_repositories" ADD CONSTRAINT "agent_run_repositories_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_repositories" ADD CONSTRAINT "agent_run_repositories_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_run_repositories" ADD CONSTRAINT "agent_run_repositories_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_starter_id_users_id_fk" FOREIGN KEY ("starter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_runs" ADD CONSTRAINT "agent_runs_account_id_agent_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."agent_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_settings" ADD CONSTRAINT "agent_settings_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_run_branches_pull_request_id_index" ON "agent_run_branches" USING btree ("pull_request_id");--> statement-breakpoint
CREATE INDEX "agent_run_events_created_at_index" ON "agent_run_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "agent_run_pushes_run_id_created_at_index" ON "agent_run_pushes" USING btree ("run_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_run_pushes_branch_id_index" ON "agent_run_pushes" USING btree ("branch_id");--> statement-breakpoint
CREATE INDEX "agent_run_repositories_repository_id_index" ON "agent_run_repositories" USING btree ("repository_id");--> statement-breakpoint
CREATE UNIQUE INDEX "agent_runs_active_prefix_unique" ON "agent_runs" USING btree ("workspace_id","branch_prefix") WHERE "agent_runs"."state" in ('queued', 'preparing', 'working');--> statement-breakpoint
CREATE INDEX "agent_runs_workspace_id_created_at_index" ON "agent_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "agent_runs_issue_id_index" ON "agent_runs" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "agent_runs_state_created_at_index" ON "agent_runs" USING btree ("state","created_at");