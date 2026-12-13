import assert from "node:assert/strict";
import { test } from "node:test";
import { localMigrationAllowed } from "./migrate-local.mjs";

test("local migration rejects remote databases and deployment environments", () => {
  for (const DATABASE_URL of [
    "postgresql://localhost:55432/taskflow",
    "postgresql://localhost:55433/taskflow_phase7_test",
  ])
    assert.equal(localMigrationAllowed({ DATABASE_URL }), true);
  for (const DATABASE_URL of [
    "postgresql://postgres/taskflow_prod",
    "postgresql://103.47.227.236/taskflow",
    "postgresql://localhost/taskflow_prod",
    "invalid",
  ])
    assert.equal(localMigrationAllowed({ DATABASE_URL }), false);
  for (const env of [
    { NODE_ENV: "production" },
    { TASKFLOW_ENV: "stg" },
    { TASKFLOW_ENV: "prod" },
  ])
    assert.equal(
      localMigrationAllowed({
        DATABASE_URL: "postgresql://localhost/taskflow",
        ...env,
      }),
      false,
    );
});
