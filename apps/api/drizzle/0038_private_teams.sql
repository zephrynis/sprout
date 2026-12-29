ALTER TYPE "public"."workspace_role" ADD VALUE 'guest';--> statement-breakpoint
CREATE TABLE "workspace_invite_teams" (
	"invite_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	CONSTRAINT "workspace_invite_teams_invite_id_team_id_pk" PRIMARY KEY("invite_id","team_id")
);
--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "is_private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_invites" ADD COLUMN "role" "workspace_role" DEFAULT 'member' NOT NULL;--> statement-breakpoint
ALTER TABLE "workspace_invite_teams" ADD CONSTRAINT "workspace_invite_teams_invite_id_workspace_invites_id_fk" FOREIGN KEY ("invite_id") REFERENCES "public"."workspace_invites"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invite_teams" ADD CONSTRAINT "workspace_invite_teams_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Who may see what in a workspace has changed, because a team became private or stopped being it.
CREATE FUNCTION sync_team_privacy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM sync_touch(new.workspace_id, 'access', new.workspace_id, false);
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync_privacy AFTER UPDATE ON "teams" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (old.is_private <> new.is_private)
  EXECUTE FUNCTION sync_team_privacy();--> statement-breakpoint
CREATE OR REPLACE FUNCTION sync_team_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  person uuid := coalesce(new.user_id, old.user_id);
  joined record;
BEGIN
  -- By itself and first, because a statement does not see what was committed while it waited.
  PERFORM FROM sync_heads WHERE workspace_id = (SELECT workspace_id FROM teams WHERE id = coalesce(new.team_id, old.team_id)) FOR UPDATE;
  SELECT id, workspace_id, is_private, created_at = now() AS is_new INTO joined FROM teams WHERE id = coalesce(new.team_id, old.team_id);
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM sync_touch(joined.workspace_id, 'team', joined.id, false);
  -- It decides what they can see of the team. In one that this transaction has created there is nothing else yet.
  IF (joined.is_private AND NOT joined.is_new)
    OR EXISTS (SELECT 1 FROM workspace_members WHERE workspace_id = joined.workspace_id AND user_id = person AND role = 'guest') THEN
    PERFORM sync_touch(joined.workspace_id, 'access', person, false, person);
  END IF;
  RETURN NULL;
END $$;
