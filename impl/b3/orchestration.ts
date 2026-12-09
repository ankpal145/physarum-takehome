/**
 * B3. A CLI task can wait on another task by writing the same orchestration
 * row the Linear path already uses. The release lock is a conditional flip
 * to `releasing` before createTask. The idempotency key uses `_`, and a retry
 * salts that key with the previous task id.
 */

export type ChildStatus = "blocked" | "ready" | "releasing" | "released" | "failed" | "skipped";

export type TaskStatus = "COMPLETED" | "FAILED" | "CANCELLED" | "TIMED_OUT" | "RUNNING";

export type ChildRow = {
  orchestrationId: string;
  subIssueId: string;
  dependsOn: readonly string[];
  status: ChildStatus;
  childTaskId?: string;
  taskStatus?: TaskStatus;
  buildPassed?: boolean;
  baseBranch?: string;
};

export type ReleaseResult =
  | { readonly kind: "released"; readonly taskId: string; readonly key: string }
  | { readonly kind: "already_released" }
  | { readonly kind: "blocked" };

const KEY_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isSuccess(status: TaskStatus, buildPassed: boolean | undefined): boolean {
  return status === "COMPLETED" && buildPassed !== false;
}

export function idempotencyKey(orchestrationId: string, nodeId: string, priorTaskId?: string): string {
  const key = priorTaskId ? `${orchestrationId}_${nodeId}_${priorTaskId}` : `${orchestrationId}_${nodeId}`;
  if (!KEY_PATTERN.test(key)) {
    throw new Error("400 idempotency key rejected");
  }
  return key;
}

export function findCycle(nodes: readonly { id: string; dependsOn: readonly string[] }[]): boolean {
  const edges = new Map(nodes.map((node) => [node.id, node.dependsOn]));
  const color = new Map<string, "grey" | "black">();
  const visit = (id: string): boolean => {
    const mark = color.get(id);
    if (mark === "grey") return true;
    if (mark === "black") return false;
    color.set(id, "grey");
    for (const next of edges.get(id) ?? []) {
      if (visit(next)) return true;
    }
    color.set(id, "black");
    return false;
  };
  return [...edges.keys()].some((id) => visit(id));
}

export class Orchestration {
  readonly rows = new Map<string, ChildRow>();
  readonly created: string[] = [];
  private readonly seenKeys = new Set<string>();

  add(row: ChildRow): void {
    if (findCycle(this.snapshot(row))) {
      throw new Error("400 cycle rejected");
    }
    this.rows.set(row.subIssueId, { ...row, dependsOn: [...row.dependsOn] });
  }

  /**
   * A body with depends_on writes the node blocked and does not invoke
   * the orchestrator. An empty depends_on is a root and is invoked.
   */
  acceptCreate(nodeId: string, dependsOn: readonly string[], invoke: () => void): ChildStatus {
    const status: ChildStatus = dependsOn.length > 0 ? "blocked" : "ready";
    this.add({
      orchestrationId: "orch_api",
      subIssueId: nodeId,
      dependsOn,
      status,
    });
    if (dependsOn.length === 0) {
      invoke();
      this.release(nodeId, "main");
    }
    return status;
  }

  /** Predecessor finished: COMPLETED and build_passed is not false. */
  onPredecessorFinished(nodeId: string, status: TaskStatus, buildPassed: boolean | undefined, branch: string): void {
    const row = this.rows.get(nodeId);
    if (!row) return;
    row.taskStatus = status;
    row.buildPassed = buildPassed;
    if (!isSuccess(status, buildPassed)) {
      row.status = "failed";
      this.skipDependents(nodeId);
      return;
    }
    for (const child of this.rows.values()) {
      if (child.status !== "blocked") continue;
      if (!child.dependsOn.includes(nodeId)) continue;
      if (child.dependsOn.every((id) => this.predecessorSucceeded(id))) {
        child.status = "ready";
        this.release(child.subIssueId, branch);
      }
    }
  }

  release(nodeId: string, baseBranch: string): ReleaseResult {
    const row = this.rows.get(nodeId);
    if (!row) return { kind: "blocked" };
    if (row.status !== "blocked" && row.status !== "ready") {
      return { kind: "already_released" };
    }
    row.status = "releasing";
    const key = idempotencyKey(row.orchestrationId, row.subIssueId, row.childTaskId);
    if (this.seenKeys.has(key)) {
      row.status = "released";
      return { kind: "already_released" };
    }
    this.seenKeys.add(key);
    const taskId = `task_${key}`;
    this.created.push(taskId);
    row.status = "released";
    row.childTaskId = taskId;
    row.baseBranch = baseBranch;
    return { kind: "released", taskId, key };
  }

  /** A retry after failure must salt the key with the dead task id. */
  retry(nodeId: string, baseBranch: string): ReleaseResult {
    const row = this.rows.get(nodeId);
    if (!row || row.status !== "failed" || !row.childTaskId) {
      throw new Error("retry requires a failed row with a prior task id");
    }
    row.status = "ready";
    return this.release(nodeId, baseBranch);
  }

  private predecessorSucceeded(nodeId: string): boolean {
    const row = this.rows.get(nodeId);
    return row !== undefined && isSuccess(row.taskStatus ?? "FAILED", row.buildPassed);
  }

  private skipDependents(failedId: string): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const child of this.rows.values()) {
        if (child.status !== "blocked" && child.status !== "ready") continue;
        if (!child.dependsOn.includes(failedId) && !child.dependsOn.some((id) => this.rows.get(id)?.status === "skipped" || this.rows.get(id)?.status === "failed")) {
          continue;
        }
        if (child.dependsOn.some((id) => {
          const dep = this.rows.get(id);
          return dep?.status === "failed" || dep?.status === "skipped";
        })) {
          child.status = "skipped";
          changed = true;
        }
      }
    }
  }

  private snapshot(extra: ChildRow): { id: string; dependsOn: readonly string[] }[] {
    const nodes = [...this.rows.values()].map((row) => ({ id: row.subIssueId, dependsOn: row.dependsOn }));
    nodes.push({ id: extra.subIssueId, dependsOn: extra.dependsOn });
    return nodes;
  }
}
