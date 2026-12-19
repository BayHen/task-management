-- DRAFT for apps/api/prisma/migrations/20261218130000_fix_slug_trigger/migration.sql
-- The shared trigger read NEW."workspaceId" inside one CASE expression, which
-- PL/pgSQL plans as a whole: every "Workspace" insert failed. Separate IF
-- branches are planned only when reached. Replaces the function in place.

CREATE OR REPLACE FUNCTION "taskflow_slug_fill"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug <> '' THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'Workspace' THEN
    NEW.slug := "taskflow_next_slug"('workspace', NULL, NEW.name);
  ELSE
    NEW.slug := "taskflow_next_slug"('project', NEW."workspaceId", NEW.name);
  END IF;
  RETURN NEW;
END
$$;
