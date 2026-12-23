CREATE TYPE "public"."pull_state" AS ENUM('draft', 'open', 'merged', 'closed');--> statement-breakpoint
ALTER TYPE "public"."notification_type" ADD VALUE 'pull_request';--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"pull_request_comments" boolean DEFAULT true NOT NULL,
	"pull_request_checks" boolean DEFAULT true NOT NULL,
	"pull_request_activity" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pull_request_accounts" (
	"user_id" uuid NOT NULL,
	"repository_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	CONSTRAINT "pull_request_accounts_user_id_repository_id_pk" PRIMARY KEY("user_id","repository_id")
);
--> statement-breakpoint
CREATE TABLE "pull_request_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid,
	"pull_request_id" uuid,
	"repository_name" text NOT NULL,
	"number" integer,
	"action" text NOT NULL,
	"account_name" text NOT NULL,
	"head_sha" text,
	"result" text NOT NULL,
	"request_id" uuid NOT NULL,
	"host_ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_actions_userId_requestId_unique" UNIQUE("user_id","request_id")
);
--> statement-breakpoint
CREATE TABLE "pull_request_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"type" text NOT NULL,
	"key" text NOT NULL,
	"actor_id" text,
	"actor_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pull_request_events_pullRequestId_key_unique" UNIQUE("pull_request_id","key")
);
--> statement-breakpoint
CREATE TABLE "pull_request_issues" (
	"pull_request_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"source" text NOT NULL,
	"removed" boolean DEFAULT false NOT NULL,
	CONSTRAINT "pull_request_issues_pull_request_id_issue_id_pk" PRIMARY KEY("pull_request_id","issue_id")
);
--> statement-breakpoint
CREATE TABLE "pull_request_reviewed" (
	"user_id" uuid NOT NULL,
	"pull_request_id" uuid NOT NULL,
	"path" text NOT NULL,
	"patch_hash" text NOT NULL,
	CONSTRAINT "pull_request_reviewed_user_id_pull_request_id_path_pk" PRIMARY KEY("user_id","pull_request_id","path")
);
--> statement-breakpoint
CREATE TABLE "pull_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"node_id" text,
	"title" text NOT NULL,
	"url" text,
	"state" "pull_state" NOT NULL,
	"author_id" text,
	"author_name" text,
	"source_branch" text NOT NULL,
	"target_branch" text NOT NULL,
	"head_sha" text NOT NULL,
	"additions" integer,
	"deletions" integer,
	"changed_files" integer,
	"core_additions" integer,
	"core_deletions" integer,
	"review_state" text DEFAULT 'none' NOT NULL,
	"reviewers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"checks_state" text DEFAULT 'none' NOT NULL,
	"auto_merge" boolean DEFAULT false NOT NULL,
	"labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"host_updated_at" timestamp with time zone NOT NULL,
	"merged_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"pushed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"synced_at" timestamp with time zone,
	CONSTRAINT "pull_requests_repositoryId_number_unique" UNIQUE("repository_id","number")
);
--> statement-breakpoint
CREATE TABLE "repositories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"integration_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"host_id" text NOT NULL,
	"name" text NOT NULL,
	"url" text,
	"private" boolean NOT NULL,
	"default_branch" text,
	"secrets" text,
	"last_event_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"next_sync_at" timestamp with time zone DEFAULT now() NOT NULL,
	"etag" text,
	"error" text,
	"error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "repositories_workspaceId_integrationId_hostId_unique" UNIQUE("workspace_id","integration_id","host_id")
);
--> statement-breakpoint
CREATE TABLE "sync_jobs" (
	"repository_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "sync_jobs_repository_id_number_pk" PRIMARY KEY("repository_id","number")
);
--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "issue_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ALTER COLUMN "event_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_attempts" ADD COLUMN "access" text;--> statement-breakpoint
ALTER TABLE "integrations" ADD COLUMN "actions_enabled" boolean;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "pull_request_event_id" uuid;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_accounts" ADD CONSTRAINT "pull_request_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_accounts" ADD CONSTRAINT "pull_request_accounts_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_accounts" ADD CONSTRAINT "pull_request_accounts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_actions" ADD CONSTRAINT "pull_request_actions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_actions" ADD CONSTRAINT "pull_request_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_actions" ADD CONSTRAINT "pull_request_actions_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_events" ADD CONSTRAINT "pull_request_events_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_issues" ADD CONSTRAINT "pull_request_issues_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_issues" ADD CONSTRAINT "pull_request_issues_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_reviewed" ADD CONSTRAINT "pull_request_reviewed_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_request_reviewed" ADD CONSTRAINT "pull_request_reviewed_pull_request_id_pull_requests_id_fk" FOREIGN KEY ("pull_request_id") REFERENCES "public"."pull_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pull_requests" ADD CONSTRAINT "pull_requests_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_integration_id_integrations_id_fk" FOREIGN KEY ("integration_id") REFERENCES "public"."integrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "repositories" ADD CONSTRAINT "repositories_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_repository_id_repositories_id_fk" FOREIGN KEY ("repository_id") REFERENCES "public"."repositories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pull_request_actions_workspace_id_created_at_index" ON "pull_request_actions" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "pull_request_actions_pull_request_id_index" ON "pull_request_actions" USING btree ("pull_request_id");--> statement-breakpoint
CREATE INDEX "pull_request_issues_issue_id_index" ON "pull_request_issues" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "pull_requests_repository_id_head_sha_index" ON "pull_requests" USING btree ("repository_id","head_sha");--> statement-breakpoint
CREATE INDEX "repositories_connection_id_index" ON "repositories" USING btree ("connection_id");--> statement-breakpoint
CREATE INDEX "sync_jobs_run_at_index" ON "sync_jobs" USING btree ("run_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_pull_request_event_id_pull_request_events_id_fk" FOREIGN KEY ("pull_request_event_id") REFERENCES "public"."pull_request_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_subject_check" CHECK (case when "notifications"."pull_request_event_id" is null
        then "notifications"."issue_id" is not null and "notifications"."event_id" is not null
        else "notifications"."issue_id" is null and "notifications"."event_id" is null
      end);