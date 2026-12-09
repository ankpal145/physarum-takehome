/**
 * J2. Secure rewrite of a tool proposal that put a privileged guest on the
 * host network with a shared GitHub PAT and a wildcard data-plane policy.
 * The rewrite is the I1 session: non-root, no host network, a repo-scoped
 * token minted by the orchestrator, and a task-scoped session policy.
 */

import { decide, mintRepoToken, type AccessRequest, type Decision } from "../i1/session.ts";

export const insecureProposal = {
  hostNetwork: true,
  privileged: true,
  runAsNonRoot: false,
  image: "agent:latest",
  githubToken: { kind: "shared-pat", secret: "shared-github-pat" },
  aws: { kind: "static-keys", secret: "compute-role-keys" },
  iam: {
    Effect: "Allow",
    Action: ["dynamodb:*", "s3:*", "secretsmanager:GetSecretValue"],
    Resource: "*",
  },
} as const;

export type SecureGuest = {
  readonly hostNetwork: false;
  readonly privileged: false;
  readonly runAsNonRoot: true;
  readonly readOnlyRootFilesystem: true;
  readonly image: string;
  readonly credentials: "session-role-only";
  readonly githubToken: ReturnType<typeof mintRepoToken>;
  readonly decide: (request: AccessRequest) => Decision;
};

export function secureGuest(taskId: string, repo: string, imageDigest: string): SecureGuest {
  return {
    hostNetwork: false,
    privileged: false,
    runAsNonRoot: true,
    readOnlyRootFilesystem: true,
    image: imageDigest,
    credentials: "session-role-only",
    githubToken: mintRepoToken(repo),
    decide: (request) => decide(taskId, request),
  };
}
