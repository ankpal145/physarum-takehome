import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { MigrationDatabase } from "./migration.ts";
import { ConcurrencyGate, helmUpgrade, taskTable, type DeployEvent } from "./pipeline.ts";

test("a failed second statement leaves the previous pods Ready", async () => {
  const db = new MigrationDatabase();
  const state = {
    digest: "sha256:old",
    helmStatus: "deployed" as const,
    helmRevision: 3,
    pods: [{ image: "sha256:old", ready: true }],
  };
  await helmUpgrade({
    db,
    state,
    revision: "ceb61c324258",
    steps: [{ sql: "create table memory" }, { sql: "create index", fail: true }],
    digest: "sha256:new",
    previousImageReads: [],
  });
  assert.equal(state.helmStatus, "failed");
  assert.equal(state.helmRevision, 4);
  assert.deepEqual(state.pods, [{ image: "sha256:old", ready: true }]);
  assert.equal(db.version, "base");
  assert.equal(db.tables.has("memory"), false);
});

test("a migration the previous image cannot read does not roll pods", async () => {
  const db = new MigrationDatabase();
  db.columns.add("platform_user.name");
  const state = {
    digest: "sha256:old",
    helmStatus: "deployed" as const,
    helmRevision: 1,
    pods: [{ image: "sha256:old", ready: true }],
  };
  await helmUpgrade({
    db,
    state,
    revision: "drop-name",
    steps: [{ sql: "drop column platform_user.name" }],
    digest: "sha256:new",
    previousImageReads: ["platform_user.name"],
  });
  assert.equal(state.helmStatus, "failed");
  assert.equal(state.digest, "sha256:old");
  assert.equal(db.columns.has("platform_user.name"), true);
});

test("two merges 30 seconds apart: the second waits, then the digest is the second commit", async () => {
  const gate = new ConcurrencyGate();
  const events: DeployEvent[] = [];
  const migrate = (commit: string) =>
    gate.run(async () => {
      const firstStillRunning = events.some(
        (event) => event.commit === "commit-a" && event.kind === "migration-start",
      ) && !events.some((event) => event.commit === "commit-a" && event.kind === "migration-end");
      if (commit === "commit-b" && firstStillRunning) {
        throw new Error("second migration started while the first was running");
      }
      events.push({ kind: "migration-start", commit });
      await new Promise((resolve) => setTimeout(resolve, commit === "commit-a" ? 30 : 5));
      events.push({ kind: "migration-end", commit });
      events.push({ kind: "pushed", commit });
      return commit;
    });
  const [first, second] = await Promise.all([migrate("commit-a"), migrate("commit-b")]);
  assert.equal(first, "commit-a");
  assert.equal(second, "commit-b");
  const pushed = events.filter((event) => event.kind === "pushed").map((event) => event.commit);
  assert.deepEqual(pushed, ["commit-a", "commit-b"]);
});

test("the workflow pins a digest, waits, and does not deploy on pull request", () => {
  const workflow = readFileSync(new URL("./workflows/deploy-agentic.yml", import.meta.url), "utf8");
  const chart = readFileSync(new URL("./helm/templates/deployment.yaml", import.meta.url), "utf8");
  const hook = readFileSync(new URL("./helm/templates/migration-job.yaml", import.meta.url), "utf8");
  assert.match(workflow, /cancel-in-progress:\s*false/);
  assert.match(workflow, /environment:\s*production/);
  assert.match(workflow, /--wait --atomic --timeout 10m/);
  assert.doesNotMatch(workflow, /pull_request:/);
  assert.match(workflow, /build-container\.sh agentic-chat service/);
  assert.equal(chart.includes("timestamp"), false);
  assert.match(chart, /revisionHistoryLimit: 10/);
  assert.match(chart, /maxUnavailable: 0/);
  assert.match(chart, /image\.digest/);
  assert.match(hook, /helm\.sh\/hook: pre-upgrade,pre-install/);
  assert.match(hook, /backoffLimit: 0/);
});

test("the task table survives a rollback deploy", () => {
  assert.equal(taskTable.removalPolicy, "RETAIN");
  assert.equal(taskTable.deletionProtection, true);
  assert.equal(taskTable.pointInTimeRecovery, true);
});
