CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"theme" jsonb,
	"imported_theme" jsonb
);
--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION sync_preferences() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  workspace uuid;
BEGIN
  PERFORM FROM sync_heads WHERE workspace_id IN (SELECT workspace_id FROM workspace_members WHERE user_id = new.user_id) ORDER BY workspace_id FOR UPDATE;
  FOR workspace IN SELECT workspace_id FROM workspace_members WHERE user_id = new.user_id ORDER BY workspace_id LOOP
    PERFORM sync_touch(workspace, 'preferences', new.user_id, false, new.user_id);
  END LOOP;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE ON "user_preferences" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_preferences();
