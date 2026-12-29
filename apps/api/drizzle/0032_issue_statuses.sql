CREATE TABLE "issue_statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"category" "issue_status" NOT NULL,
	"name" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "issue_statuses_workspaceId_name_unique" UNIQUE("workspace_id","name")
);
--> statement-breakpoint
ALTER TABLE "issues" ADD COLUMN "status_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_statuses" ADD CONSTRAINT "issue_statuses_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_status_id_issue_statuses_id_fk" FOREIGN KEY ("status_id") REFERENCES "public"."issue_statuses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE FUNCTION add_default_issue_statuses() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO issue_statuses (workspace_id, category, name, position)
	VALUES (NEW.id, 'backlog', 'Backlog', 0), (NEW.id, 'todo', 'Todo', 0), (NEW.id, 'in_progress', 'In progress', 0), (NEW.id, 'done', 'Done', 0);
	RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER add_default_issue_statuses AFTER INSERT ON "workspaces" FOR EACH ROW EXECUTE FUNCTION add_default_issue_statuses();--> statement-breakpoint
INSERT INTO "issue_statuses" ("workspace_id", "category", "name", "position")
SELECT w."id", s."category"::issue_status, s."name", 0
FROM "workspaces" w, (VALUES ('backlog', 'Backlog'), ('todo', 'Todo'), ('in_progress', 'In progress'), ('done', 'Done')) AS s ("category", "name");--> statement-breakpoint
UPDATE "issues" i SET "status_id" = s."id" FROM "issue_statuses" s WHERE s."workspace_id" = i."workspace_id" AND s."category" = i."status";--> statement-breakpoint
-- The previous version only writes the category, and runs for a moment longer during an upgrade.
CREATE FUNCTION set_default_issue_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM issue_statuses WHERE id = NEW.status_id AND workspace_id = NEW.workspace_id AND category = NEW.status) THEN
		SELECT id INTO NEW.status_id FROM issue_statuses
		WHERE workspace_id = NEW.workspace_id AND category = NEW.status
		ORDER BY position, id LIMIT 1 FOR KEY SHARE;
	END IF;
	RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER set_default_issue_status BEFORE INSERT OR UPDATE OF "status", "status_id" ON "issues" FOR EACH ROW EXECUTE FUNCTION set_default_issue_status();
