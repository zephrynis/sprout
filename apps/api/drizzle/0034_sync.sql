CREATE TABLE "sync_changes" (
	"workspace_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"user_id" uuid,
	"version" bigint NOT NULL,
	"deleted" boolean NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_changes_workspace_id_entity_entity_id_pk" PRIMARY KEY("workspace_id","entity","entity_id")
);
--> statement-breakpoint
CREATE TABLE "sync_heads" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	"pruned_to" bigint DEFAULT 0 NOT NULL,
	"epoch" uuid DEFAULT gen_random_uuid() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_changes" ADD CONSTRAINT "sync_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_heads" ADD CONSTRAINT "sync_heads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sync_changes_workspace_id_version_index" ON "sync_changes" USING btree ("workspace_id","version");--> statement-breakpoint
CREATE INDEX "notifications_event_id_index" ON "notifications" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "notifications_agent_run_id_index" ON "notifications" USING btree ("agent_run_id");--> statement-breakpoint
INSERT INTO "sync_heads" ("workspace_id") SELECT "id" FROM "workspaces";--> statement-breakpoint
CREATE FUNCTION sync_start() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO sync_heads (workspace_id) VALUES (new.id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_touch(workspace uuid, kind text, item uuid, is_deleted boolean, only_for uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  now_at bigint;
BEGIN
  -- Once for each transaction: after that, the row is this transaction's own.
  UPDATE sync_heads SET version = version + 1 WHERE workspace_id = workspace AND xmin <> pg_current_xact_id()::xid;
  SELECT version INTO now_at FROM sync_heads WHERE workspace_id = workspace;
  -- The workspace or the person is being deleted, and with them everything about it.
  IF NOT FOUND OR (only_for IS NOT NULL AND NOT EXISTS (SELECT FROM users WHERE id = only_for)) THEN
    RETURN;
  END IF;
  INSERT INTO sync_changes (workspace_id, entity, entity_id, user_id, version, deleted) VALUES (workspace, kind, item, only_for, now_at, is_deleted)
    ON CONFLICT (workspace_id, entity, entity_id) DO UPDATE SET user_id = excluded.user_id, version = excluded.version, deleted = excluded.deleted, changed_at = now();
  PERFORM pg_notify('sprout_sync', workspace::text);
END $$;--> statement-breakpoint
CREATE FUNCTION sync_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'DELETE' THEN
    PERFORM sync_touch(old.workspace_id, tg_argv[0], old.id, true);
  ELSE
    PERFORM sync_touch(new.workspace_id, tg_argv[0], new.id, false);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_issue_label() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(workspace_id, 'issue', id, false) FROM issues WHERE id = coalesce(new.issue_id, old.issue_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_project_team() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(workspace_id, 'project', id, false) FROM projects WHERE id = coalesce(new.project_id, old.project_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_team_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(workspace_id, 'team', id, false) FROM teams WHERE id = coalesce(new.team_id, old.team_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(coalesce(new.workspace_id, old.workspace_id), 'member', coalesce(new.user_id, old.user_id), tg_op = 'DELETE');
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_user() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  touched record;
BEGIN
  FOR touched IN
    SELECT workspace_id, 'member' AS kind, user_id AS item, NULL::uuid AS only_for FROM workspace_members WHERE user_id = new.id
    UNION ALL
    SELECT workspace_id, 'project', id, NULL FROM projects WHERE lead_id = new.id AND old.name <> new.name
    UNION ALL
    SELECT notifications.workspace_id, 'notification', notifications.id, notifications.user_id
      FROM notifications JOIN issue_events ON issue_events.id = notifications.event_id
      WHERE issue_events.actor_id = new.id AND old.name <> new.name
    -- Transactions that change several workspaces lock them in the same order.
    ORDER BY workspace_id
  LOOP
    PERFORM sync_touch(touched.workspace_id, touched.kind, touched.item, false, touched.only_for);
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'DELETE' THEN
    PERFORM sync_touch(old.workspace_id, 'notification', old.id, true, old.user_id);
  ELSE
    PERFORM sync_touch(new.workspace_id, 'notification', new.id, false, new.user_id);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_issue_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(workspace_id, 'notification', id, false, user_id) FROM notifications WHERE event_id = new.id;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_integration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  touched record;
BEGIN
  FOR touched IN SELECT workspace_id, id FROM repositories WHERE integration_id = new.id ORDER BY workspace_id LOOP
    PERFORM sync_touch(touched.workspace_id, 'repository', touched.id, false);
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_pull() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Not found if the repository is being deleted. Clients then drop all of its pull requests.
  PERFORM sync_touch(workspace_id, 'pull', coalesce(new.id, old.id), tg_op = 'DELETE') FROM repositories WHERE id = coalesce(new.repository_id, old.repository_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_pull_part() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(repositories.workspace_id, 'pull', pull_requests.id, false)
    FROM pull_requests JOIN repositories ON repositories.id = pull_requests.repository_id
    WHERE pull_requests.id = coalesce(new.pull_request_id, old.pull_request_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_run(run uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(workspace_id, 'run', id, false) FROM agent_runs WHERE id = run;
  PERFORM sync_touch(workspace_id, 'notification', id, false, user_id) FROM notifications WHERE agent_run_id = run;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_agent_run() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF tg_op = 'DELETE' THEN
    PERFORM sync_touch(old.workspace_id, 'run', old.id, true);
  ELSE
    PERFORM sync_run(new.id);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_run_part() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_run(coalesce(new.run_id, old.run_id));
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_run_branch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_run(run_id) FROM agent_run_repositories WHERE id = coalesce(new.run_repository_id, old.run_repository_id);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER sync_start AFTER INSERT ON "workspaces" FOR EACH ROW EXECUTE FUNCTION sync_start();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "teams" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('team');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "issue_statuses" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('status');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "labels" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('label');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "projects" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('project');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "issues" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('issue');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "issue_labels" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_issue_label();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "project_teams" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_project_team();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "team_members" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_team_member();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "workspace_members" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_member();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER UPDATE ON "users" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (to_jsonb(old) - '{password_hash,is_admin}'::text[] IS DISTINCT FROM to_jsonb(new) - '{password_hash,is_admin}'::text[])
  EXECUTE FUNCTION sync_user();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "notifications" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_notification();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER UPDATE ON "issue_events" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_issue_event();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR DELETE ON "repositories" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_item('repository');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_update AFTER UPDATE ON "repositories" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (to_jsonb(old) - '{secrets,last_event_at,synced_at,next_sync_at,etag,error_at}'::text[] IS DISTINCT FROM to_jsonb(new) - '{secrets,last_event_at,synced_at,next_sync_at,etag,error_at}'::text[]
    OR (old.synced_at IS NULL) <> (new.synced_at IS NULL))
  EXECUTE FUNCTION sync_item('repository');--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER UPDATE ON "integrations" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (old.name <> new.name OR old.provider <> new.provider)
  EXECUTE FUNCTION sync_integration();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR DELETE ON "pull_requests" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_pull();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_update AFTER UPDATE ON "pull_requests" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (to_jsonb(old) - '{synced_at,pushed_at}'::text[] IS DISTINCT FROM to_jsonb(new) - '{synced_at,pushed_at}'::text[])
  EXECUTE FUNCTION sync_pull();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR DELETE ON "pull_request_issues" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_pull_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_update AFTER UPDATE ON "pull_request_issues" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (old.* IS DISTINCT FROM new.*)
  EXECUTE FUNCTION sync_pull_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE ON "pull_request_actions" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (new.action = 'merge')
  EXECUTE FUNCTION sync_pull_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR DELETE ON "agent_runs" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_agent_run();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_update AFTER UPDATE ON "agent_runs" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (to_jsonb(old) - '{input,issue_answers,due_at,claim_id,failing_since,remove_at,stop_pending,push_until,connection_id,account_id,account_revision,committer_email,limits}'::text[]
    IS DISTINCT FROM to_jsonb(new) - '{input,issue_answers,due_at,claim_id,failing_since,remove_at,stop_pending,push_until,connection_id,account_id,account_revision,committer_email,limits}'::text[])
  EXECUTE FUNCTION sync_agent_run();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "agent_reviews" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_run_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "agent_run_pushes" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_run_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "agent_run_repositories" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_run_part();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "agent_run_branches" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_run_branch();
