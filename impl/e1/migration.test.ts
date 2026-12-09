import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRevision, applyRevisionUnlocked, MigrationDatabase } from "./migration.ts";

const revision = "cf7b9ef1aebd";
const steps = [{ sql: "create table platform_user" }];

test("two runners, one database: one applies, the other no-ops", async () => {
  const db = new MigrationDatabase();
  const results = await Promise.all([
    applyRevision(db, revision, steps, "pod-a"),
    applyRevision(db, revision, steps, "pod-b"),
  ]);
  assert.deepEqual(results.sort(), ["applied", "noop"]);
  assert.equal(db.version, revision);
  assert.equal(db.tables.size, 1);
});

test("without the lock, the second runner hits a duplicate table", () => {
  const db = new MigrationDatabase();
  assert.equal(applyRevisionUnlocked(db, revision, steps), "applied");
  assert.throws(
    () => applyRevisionUnlocked(db, "other", steps),
    /duplicate table platform_user/,
  );
});

test("a failure on the second statement rolls the first statement back", async () => {
  const db = new MigrationDatabase();
  await assert.rejects(
    applyRevision(
      db,
      "ceb61c324258",
      [{ sql: "create table memory" }, { sql: "create index", fail: true }],
      "pod-a",
    ),
    /statement failed/,
  );
  assert.equal(db.version, "base");
  assert.equal(db.tables.has("memory"), false);
});
