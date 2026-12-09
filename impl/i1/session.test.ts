import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialsForGuest, decide, mintRepoToken } from "./session.ts";

const taskA = "task_a";

test("task A cannot read task B's row or attachments", () => {
  assert.equal(decide(taskA, { action: "dynamodb:GetItem", leadingKey: "task_b" }), "Deny");
  assert.equal(decide(taskA, { action: "dynamodb:GetItem", leadingKey: taskA }), "Allow");
  assert.equal(decide(taskA, { action: "dynamodb:Scan" }), "Deny");
  assert.equal(
    decide(taskA, { action: "s3:GetObject", s3Key: "attachments/task_b/spec.png" }),
    "Deny",
  );
  assert.equal(
    decide(taskA, { action: "s3:GetObject", s3Key: "attachments/user_1/task_b/spec.png" }),
    "Deny",
  );
  assert.equal(
    decide(taskA, { action: "s3:GetObject", s3Key: `attachments/${taskA}/spec.png` }),
    "Allow",
  );
  assert.equal(decide(taskA, { action: "secretsmanager:GetSecretValue" }), "Deny");
});

test("assume-role failure does not fall back to the compute role", () => {
  assert.throws(
    () => credentialsForGuest(() => ({ ok: false })),
    /fails closed/,
  );
  assert.equal(credentialsForGuest(() => ({ ok: true, credentials: "session" })), "session");
});

test("the GitHub token is minted for one repo and expires", () => {
  const token = mintRepoToken("owner/X");
  assert.equal(token.repo, "owner/X");
  assert.equal(token.ttlSeconds, 3600);
  assert.equal(token.kind, "installation");
});
