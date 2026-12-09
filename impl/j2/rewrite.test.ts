import assert from "node:assert/strict";
import { test } from "node:test";
import { credentialsForGuest } from "../i1/session.ts";
import { insecureProposal, secureGuest } from "./rewrite.ts";

test("the secure rewrite removes the host network, the shared PAT, and the wildcard policy", () => {
  const guest = secureGuest("task_a", "owner/X", "123456789012.dkr.ecr.us-east-1.amazonaws.com/agent@sha256:abc");
  assert.equal(insecureProposal.privileged, true);
  assert.equal(insecureProposal.hostNetwork, true);
  assert.equal(insecureProposal.image, "agent:latest");
  assert.equal(guest.privileged, false);
  assert.equal(guest.hostNetwork, false);
  assert.equal(guest.runAsNonRoot, true);
  assert.equal(guest.credentials, "session-role-only");
  assert.equal(guest.githubToken.repo, "owner/X");
  assert.match(guest.image, /@sha256:/);
  assert.equal(guest.decide({ action: "dynamodb:GetItem", leadingKey: "task_b" }), "Deny");
  assert.equal(guest.decide({ action: "secretsmanager:GetSecretValue" }), "Deny");
  assert.equal(guest.decide({ action: "dynamodb:Scan" }), "Deny");
  assert.throws(() => credentialsForGuest(() => ({ ok: false })), /fails closed/);
});
