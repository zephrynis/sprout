ALTER TABLE "sync_changes" DROP CONSTRAINT "sync_changes_user_id_users_id_fk";--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_touch(workspace uuid, kind text, item uuid, is_deleted boolean, only_for uuid DEFAULT NULL) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  now_at bigint;
BEGIN
  -- Once for each transaction: after that, the row is this transaction's own.
  UPDATE sync_heads SET version = version + 1 WHERE workspace_id = workspace AND xmin <> pg_current_xact_id()::xid;
  SELECT version INTO now_at FROM sync_heads WHERE workspace_id = workspace;
  -- The workspace is being deleted, and with it everything about it.
  IF NOT FOUND THEN
    RETURN;
  END IF;
  INSERT INTO sync_changes (workspace_id, entity, entity_id, user_id, version, deleted) VALUES (workspace, kind, item, only_for, now_at, is_deleted)
    ON CONFLICT (workspace_id, entity, entity_id) DO UPDATE SET user_id = excluded.user_id, version = excluded.version, deleted = excluded.deleted, changed_at = now();
  PERFORM pg_notify('sprout_sync', workspace::text);
END $$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_member() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(coalesce(new.workspace_id, old.workspace_id), 'member', coalesce(new.user_id, old.user_id), tg_op = 'DELETE');
  -- Also for someone who comes back, whose browser can still have the copy from before.
  IF tg_op <> 'DELETE' AND old.role IS DISTINCT FROM new.role THEN
    PERFORM sync_touch(new.workspace_id, 'access', new.user_id, false, new.user_id);
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE FUNCTION sync_of_user(person uuid, is_renamed boolean) RETURNS TABLE (workspace_id uuid, kind text, item uuid, only_for uuid) LANGUAGE sql STABLE AS $$
  SELECT workspace_id, 'member', user_id, NULL::uuid FROM workspace_members WHERE user_id = person
  UNION ALL
  SELECT workspace_id, 'project', id, NULL FROM projects WHERE lead_id = person AND is_renamed
  UNION ALL
  SELECT notifications.workspace_id, 'notification', notifications.id, notifications.user_id
    FROM notifications JOIN issue_events ON issue_events.id = notifications.event_id
    WHERE issue_events.actor_id = person AND is_renamed
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_user() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  touched record;
BEGIN
  -- By itself, because a statement does not see what was committed while it waited. In the order that everyone takes them.
  PERFORM FROM sync_heads WHERE workspace_id IN (SELECT found.workspace_id FROM sync_of_user(new.id, old.name <> new.name) found) ORDER BY workspace_id FOR UPDATE;
  FOR touched IN SELECT * FROM sync_of_user(new.id, old.name <> new.name) ORDER BY workspace_id LOOP
    PERFORM sync_touch(touched.workspace_id, touched.kind, touched.item, false, touched.only_for);
  END LOOP;
  RETURN NULL;
END $$;
