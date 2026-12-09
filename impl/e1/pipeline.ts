/**
 * Staging, then production, one digest, one migration at a time.
 * A failed pre-upgrade hook leaves the running pods on the previous image.
 * `--atomic` rolls the Deployment back. It does not roll the schema back,
 * which is why the old-image check runs before pods are replaced.
 */

import {
  applyRevision,
  MigrationDatabase,
  previousImageCanRead,
  type Step,
} from "./migration.ts";

export type Pod = { readonly image: string; readonly ready: boolean };

export type ReleaseState = {
  digest: string;
  helmStatus: "deployed" | "failed";
  helmRevision: number;
  pods: Pod[];
};

export async function helmUpgrade(opts: {
  db: MigrationDatabase;
  state: ReleaseState;
  revision: string;
  steps: readonly Step[];
  digest: string;
  previousImageReads: readonly string[];
}): Promise<void> {
  const podsBefore = opts.state.pods.map((pod) => ({ ...pod }));
  const fail = () => {
    opts.state.helmRevision += 1;
    opts.state.helmStatus = "failed";
    opts.state.pods = podsBefore;
  };
  const scratch = new MigrationDatabase();
  scratch.restore(opts.db.snapshot());
  try {
    await applyRevision(scratch, opts.revision, opts.steps, `scratch-${opts.digest}`);
  } catch {
    fail();
    return;
  }
  if (!previousImageCanRead(scratch.columns, opts.previousImageReads)) {
    fail();
    return;
  }
  await applyRevision(opts.db, opts.revision, opts.steps, `prod-${opts.digest}`);
  opts.state.pods = [{ image: opts.digest, ready: true }];
  opts.state.digest = opts.digest;
  opts.state.helmRevision += 1;
  opts.state.helmStatus = "deployed";
}

export type DeployEvent = {
  readonly kind: "migration-start" | "migration-end" | "pushed";
  readonly commit: string;
};

/** GitHub Actions concurrency group with cancel-in-progress false. */
export class ConcurrencyGate {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(() => fn());
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

export const taskTable = {
  removalPolicy: "RETAIN",
  deletionProtection: true,
  pointInTimeRecovery: true,
} as const;
