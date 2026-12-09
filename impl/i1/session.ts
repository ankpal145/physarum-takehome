/**
 * I1. The guest's only AWS credentials are the assumed session.
 * Assume-role failure fails the task. There is no fallback to the compute role.
 * DynamoDB is limited to this task's leading key. Scan is absent.
 * Secrets Manager is absent. Attachments are under the task id, not the user id.
 */

export type Action =
  | "dynamodb:GetItem"
  | "dynamodb:PutItem"
  | "dynamodb:Query"
  | "dynamodb:Scan"
  | "s3:GetObject"
  | "secretsmanager:GetSecretValue"
  | "bedrock:InvokeModel";

export type AccessRequest = {
  readonly action: Action;
  readonly leadingKey?: string;
  readonly s3Key?: string;
};

export type Decision = "Allow" | "Deny";

export function decide(taskId: string, request: AccessRequest): Decision {
  if (request.action === "dynamodb:Scan") return "Deny";
  if (request.action === "secretsmanager:GetSecretValue") return "Deny";
  if (request.action.startsWith("dynamodb:")) {
    return request.leadingKey === taskId ? "Allow" : "Deny";
  }
  if (request.action === "s3:GetObject") {
    const prefix = `attachments/${taskId}/`;
    return request.s3Key?.startsWith(prefix) ? "Allow" : "Deny";
  }
  if (request.action === "bedrock:InvokeModel") return "Allow";
  return "Deny";
}

export type AssumeResult = { readonly ok: true; readonly credentials: "session" } | { readonly ok: false };

/** Fail closed. The compute role is not a credential the guest may use. */
export function credentialsForGuest(assume: () => AssumeResult): "session" {
  const result = assume();
  if (!result.ok) {
    throw new Error("assume-role failed; task fails closed");
  }
  return result.credentials;
}

export type GithubToken = {
  readonly kind: "installation";
  readonly repo: string;
  readonly permissions: readonly ["contents:write", "pull_requests:write"];
  readonly ttlSeconds: number;
};

/** Minted by the orchestrator. The guest never receives the installation secret. */
export function mintRepoToken(repo: string): GithubToken {
  return {
    kind: "installation",
    repo,
    permissions: ["contents:write", "pull_requests:write"],
    ttlSeconds: 3600,
  };
}
