-- DRAFT for apps/api/prisma/migrations/20261218150000_slug_backfill_length/migration.sql
-- 20261218120000 backfilled with the first taskflow_next_slug, which could
-- store up to 50 characters for long duplicate names. The slug migrations ship
-- together, so no such URL has been issued yet: reissue only those slugs with
-- the corrected function (oldest first). Every other slug is unchanged.

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT id, name FROM "Workspace" WHERE length(slug) > 48
    ORDER BY "createdAt", id LOOP
    UPDATE "Workspace" SET slug = "taskflow_next_slug"('workspace', NULL, r.name)
    WHERE id = r.id;
  END LOOP;
  FOR r IN SELECT id, "workspaceId", name FROM "Project" WHERE length(slug) > 48
    ORDER BY "createdAt", id LOOP
    UPDATE "Project" SET slug = "taskflow_next_slug"('project', r."workspaceId", r.name)
    WHERE id = r.id;
  END LOOP;
END
$$;
