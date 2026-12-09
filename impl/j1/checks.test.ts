/**
 * J1. The three checks required before trusting a migration-on-release design.
 * The behaviour lives in impl/e1. These tests are the names from the writeup.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRevision, MigrationDatabase } from "../e1/migration.ts";
import { ConcurrencyGate, helmUpgrade } from "../e1/pipeline.ts";

test("1. two copies of the hook, one empty database, alembic_version is head", async () => {
  const db = new MigrationDatabase();
  const head = "ceb61c324258";
  const steps = [{ sql: "create table platform_user" }, { sql: "create table memory" }];
  const results = await Promise.all([
    applyRevision(db, head, steps, "hook-1"),
    applyRevision(db, head, steps, "hook-2"),
  ]);
  assert.deepEqual(results.sort(), ["applied", "noop"]);
  assert.equal(db.version, head);
  assert.equal(db.tables.has("platform_user"), true);
  assert.equal(db.tables.has("memory"), true);
});

test("2. a migration that throws on the second statement leaves the previous pods Ready", async () => {
  const db = new MigrationDatabase();
  const state = {
    digest: "sha256:previous",
    helmStatus: "deployed" as const,
    helmRevision: 2,
    pods: [{ image: "sha256:previous", ready: true }],
  };
  await helmUpgrade({
    db,
    state,
    revision: "bad",
    steps: [{ sql: "create table memory" }, { sql: "alter memory", fail: true }],
    digest: "sha256:next",
    previousImageReads: [],
  });
  assert.equal(db.tables.has("memory"), false);
  assert.equal(state.pods[0]?.ready, true);
  assert.equal(state.pods[0]?.image, "sha256:previous");
  assert.equal(state.helmStatus, "failed");
});

test("3. two merges 30 seconds apart: the second waits, then the running digest is the second commit", async () => {
  const gate = new ConcurrencyGate();
  let inFlight = 0;
  let maxInFlight = 0;
  const digests: string[] = [];
  const deploy = (digest: string, ms: number) =>
    gate.run(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, ms));
      digests.push(digest);
      inFlight -= 1;
    });
  await Promise.all([deploy("sha256:first", 30), deploy("sha256:second", 5)]);
  assert.equal(maxInFlight, 1);
  assert.equal(digests.at(-1), "sha256:second");
});
