-- DRAFT for apps/api/prisma/migrations/20261218140000_slug_suffix_length/migration.sql
-- Keep every slug within 48 characters, suffix included: "<base>-2" trims the
-- base instead of growing past the limit. Only future inserts change; slugs
-- already stored are kept so existing links stay valid.

CREATE OR REPLACE FUNCTION "taskflow_next_slug"(kind TEXT, workspace UUID, source TEXT) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  base TEXT := "taskflow_slugify"(source, kind);
  candidate TEXT := base;
  n INT := 1;
BEGIN
  IF kind = 'workspace' THEN
    PERFORM pg_advisory_xact_lock(hashtext('taskflow-slug'), 0);
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('taskflow-slug'), hashtext(workspace::TEXT));
  END IF;
  WHILE (kind = 'workspace' AND EXISTS (SELECT 1 FROM "Workspace" WHERE slug = candidate))
     OR (kind <> 'workspace' AND EXISTS (
          SELECT 1 FROM "Project" WHERE "workspaceId" = workspace AND slug = candidate))
  LOOP
    n := n + 1;
    candidate := rtrim(left(base, 48 - length('-' || n)), '-') || '-' || n;
  END LOOP;
  RETURN candidate;
END
$$;
