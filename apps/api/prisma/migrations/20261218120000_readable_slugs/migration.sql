-- DRAFT for apps/api/prisma/migrations/20261218120000_readable_slugs/migration.sql
-- Readable URL slugs for workspaces (unique) and projects (unique per workspace).
-- Additive: two new columns, filled for existing rows, then by an insert trigger.
-- No existing column or row is removed. Slugs never change after insert, so
-- shared links survive renames.

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN "slug" VARCHAR(64) NOT NULL DEFAULT '';
ALTER TABLE "Project" ADD COLUMN "slug" VARCHAR(64) NOT NULL DEFAULT '';

-- "Dự án Đổi mới" -> "du-an-doi-moi"; "Lucky Seven's" -> "lucky-sevens".
CREATE FUNCTION "taskflow_slugify"(source TEXT, fallback TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT COALESCE(NULLIF(trim(BOTH '-' FROM left(
    regexp_replace(
      translate(
        regexp_replace(
          regexp_replace(normalize(lower(source), NFD), '[\u0300-\u036f]', '', 'g'),
          '[''’]', '', 'g'),
        'đ', 'd'),
      '[^a-z0-9]+', '-', 'g'),
    48)), ''), fallback)
$$;

-- First free "<base>", "<base>-2", ... Callers serialize through the advisory lock.
CREATE FUNCTION "taskflow_next_slug"(kind TEXT, workspace UUID, source TEXT) RETURNS TEXT
LANGUAGE plpgsql AS $$
DECLARE
  base TEXT := "taskflow_slugify"(source, kind);
  candidate TEXT := base;
  n INT := 1;
BEGIN
  IF kind = 'workspace' THEN
    PERFORM pg_advisory_xact_lock(hashtext('taskflow-slug'), 0);
    WHILE EXISTS (SELECT 1 FROM "Workspace" WHERE slug = candidate) LOOP
      n := n + 1;
      candidate := base || '-' || n;
    END LOOP;
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('taskflow-slug'), hashtext(workspace::TEXT));
    WHILE EXISTS (
      SELECT 1 FROM "Project" WHERE "workspaceId" = workspace AND slug = candidate
    ) LOOP
      n := n + 1;
      candidate := base || '-' || n;
    END LOOP;
  END IF;
  RETURN candidate;
END
$$;

-- Backfill oldest first so the original keeps the bare slug.
-- One UPDATE per row so each lookup sees the slugs assigned before it.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id, name FROM "Workspace" ORDER BY "createdAt", id LOOP
    UPDATE "Workspace" SET slug = "taskflow_next_slug"('workspace', NULL, r.name)
    WHERE id = r.id;
  END LOOP;
  FOR r IN SELECT id, "workspaceId", name FROM "Project" ORDER BY "createdAt", id LOOP
    UPDATE "Project" SET slug = "taskflow_next_slug"('project', r."workspaceId", r.name)
    WHERE id = r.id;
  END LOOP;
END
$$;

-- CreateIndex
CREATE UNIQUE INDEX "Workspace_slug_key" ON "Workspace"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Project_workspaceId_slug_key" ON "Project"("workspaceId", "slug");

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_slug_filled" CHECK (slug <> '');
ALTER TABLE "Project" ADD CONSTRAINT "Project_slug_filled" CHECK (slug <> '');

CREATE FUNCTION "taskflow_slug_fill"() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.slug = '' THEN
    NEW.slug := CASE TG_TABLE_NAME
      WHEN 'Workspace' THEN "taskflow_next_slug"('workspace', NULL, NEW.name)
      ELSE "taskflow_next_slug"('project', NEW."workspaceId", NEW.name)
    END;
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER "Workspace_slug_fill" BEFORE INSERT ON "Workspace"
  FOR EACH ROW EXECUTE FUNCTION "taskflow_slug_fill"();
CREATE TRIGGER "Project_slug_fill" BEFORE INSERT ON "Project"
  FOR EACH ROW EXECUTE FUNCTION "taskflow_slug_fill"();
