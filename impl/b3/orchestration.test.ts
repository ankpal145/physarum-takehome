import assert from "node:assert/strict";
import { test } from "node:test";
import { findCycle, idempotencyKey, isSuccess, Orchestration } from "./orchestration.ts";

test("COMPLETED with a red build does not release B", () => {
  assert.equal(isSuccess("COMPLETED", false), false);
  assert.equal(isSuccess("COMPLETED", undefined), true);
  assert.equal(isSuccess("COMPLETED", true), true);
  const graph = new Orchestration();
  graph.add({ orchestrationId: "orch_1", subIssueId: "A", dependsOn: [], status: "released", childTaskId: "task_A" });
  graph.add({ orchestrationId: "orch_1", subIssueId: "B", dependsOn: ["A"], status: "blocked" });
  graph.onPredecessorFinished("A", "COMPLETED", false, "abca/column");
  assert.equal(graph.rows.get("B")?.status, "skipped");
  assert.equal(graph.created.length, 0);
});

test("two releasers create one task", () => {
  const graph = new Orchestration();
  graph.add({ orchestrationId: "orch_1", subIssueId: "B", dependsOn: [], status: "ready" });
  const first = graph.release("B", "main");
  const second = graph.release("B", "main");
  assert.equal(first.kind, "released");
  assert.equal(second.kind, "already_released");
  assert.equal(graph.created.length, 1);
});

test("a retry salts the key with the dead task id", () => {
  const graph = new Orchestration();
  graph.add({ orchestrationId: "orch_1", subIssueId: "B", dependsOn: [], status: "ready" });
  const first = graph.release("B", "main");
  assert.equal(first.kind, "released");
  graph.rows.get("B")!.status = "failed";
  const second = graph.retry("B", "abca/column");
  assert.equal(second.kind, "released");
  if (first.kind === "released" && second.kind === "released") {
    assert.notEqual(first.key, second.key);
    assert.match(second.key, /task_/);
  }
  assert.equal(graph.created.length, 2);
});

test("a hash in the node id is a 400 and the child does not start", () => {
  assert.throws(() => idempotencyKey("orch_1", "node#1"), /400/);
});

test("depends_on does not invoke the orchestrator; a cycle is rejected", () => {
  const graph = new Orchestration();
  let invoked = 0;
  const status = graph.acceptCreate("B", ["A"], () => {
    invoked += 1;
  });
  assert.equal(status, "blocked");
  assert.equal(invoked, 0);
  graph.add({ orchestrationId: "orch_api", subIssueId: "A", dependsOn: [], status: "released", taskStatus: "COMPLETED", buildPassed: true });
  graph.onPredecessorFinished("A", "COMPLETED", true, "abca/column");
  assert.equal(graph.rows.get("B")?.status, "released");
  assert.equal(graph.rows.get("B")?.baseBranch, "abca/column");
  assert.equal(findCycle([
    { id: "A", dependsOn: ["B"] },
    { id: "B", dependsOn: ["A"] },
  ]), true);
  assert.throws(
    () => graph.add({ orchestrationId: "orch_api", subIssueId: "C", dependsOn: ["C"], status: "blocked" }),
    /cycle/,
  );
});
