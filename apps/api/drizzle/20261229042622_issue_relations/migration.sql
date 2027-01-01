CREATE TYPE "public"."issue_relation_type" AS ENUM('blocks', 'related');--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'blocked_by_added';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'blocked_by_removed';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'blocking_added';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'blocking_removed';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'related_added';--> statement-breakpoint
ALTER TYPE "public"."issue_event_type" ADD VALUE 'related_removed';--> statement-breakpoint
CREATE TABLE "issue_relations" (
	"issue_id" uuid NOT NULL,
	"other_id" uuid NOT NULL,
	"type" "issue_relation_type" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_relations_issue_id_other_id_pk" PRIMARY KEY("issue_id","other_id"),
	CONSTRAINT "issue_relations_not_itself" CHECK ("issue_relations"."issue_id" <> "issue_relations"."other_id")
);
--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_issue_id_issues_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_relations" ADD CONSTRAINT "issue_relations_other_id_issues_id_fk" FOREIGN KEY ("other_id") REFERENCES "public"."issues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_relations_pair_index" ON "issue_relations" USING btree (least("issue_id", "other_id"),greatest("issue_id", "other_id"));--> statement-breakpoint
CREATE INDEX "issue_relations_other_id_index" ON "issue_relations" USING btree ("other_id");--> statement-breakpoint
CREATE FUNCTION sync_issue_relation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- An issue that is being deleted is no longer found, and its own trigger mentions it.
  PERFORM sync_touch(workspace_id, 'issue', id, false) FROM issues
    WHERE id IN (coalesce(new.issue_id, old.issue_id), coalesce(new.other_id, old.other_id));
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER sync AFTER INSERT OR UPDATE OR DELETE ON "issue_relations" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION sync_issue_relation();
