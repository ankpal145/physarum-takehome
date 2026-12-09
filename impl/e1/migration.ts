/**
 * Pre-upgrade migration, the E1 shape.
 *
 * One runner holds a Postgres-style advisory lock. The revision runs in a
 * transaction: a failed statement restores the snapshot, so a later statement
 * cannot leave the first statement visible. A second runner that arrives
 * while the lock is held waits, then sees the revision already applied and
 * no-ops. That is the check against two pods both running `alembic upgrade`.
 */

export type Step = {
  readonly sql: string;
  readonly fail?: boolean;
};

type Snapshot = {
  version: string;
  tables: Set<string>;
  columns: Set<string>;
};

export class MigrationDatabase {
  version = "base";
  readonly tables = new Set<string>();
  readonly columns = new Set<string>();
  private holder: string | null = null;
  private readonly queue: Array<() => void> = [];

  snapshot(): Snapshot {
    return {
      version: this.version,
      tables: new Set(this.tables),
      columns: new Set(this.columns),
    };
  }

  restore(saved: Snapshot): void {
    this.version = saved.version;
    this.tables.clear();
    for (const table of saved.tables) this.tables.add(table);
    this.columns.clear();
    for (const column of saved.columns) this.columns.add(column);
  }

  async locked<T>(runner: string, fn: () => Promise<T>): Promise<T> {
    await this.acquire(runner);
    try {
      return await fn();
    } finally {
      this.release(runner);
    }
  }

  private acquire(runner: string): Promise<void> {
    if (this.holder === null) {
      this.holder = runner;
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.queue.push(() => {
        this.holder = runner;
        resolve();
      });
    });
  }

  private release(runner: string): void {
    if (this.holder !== runner) return;
    this.holder = null;
    const next = this.queue.shift();
    next?.();
  }
}

export type ApplyResult = "applied" | "noop";

/** Apply one revision under the advisory lock. */
export async function applyRevision(
  db: MigrationDatabase,
  revision: string,
  steps: readonly Step[],
  runner: string,
): Promise<ApplyResult> {
  return db.locked(runner, async () => applyBody(db, revision, steps));
}

/**
 * The same body with no lock. Two callers both observe `base` and the second
 * hits a duplicate table. J1 check 1 fails the design if this path is what
 * a pod start hook uses.
 */
export function applyRevisionUnlocked(
  db: MigrationDatabase,
  revision: string,
  steps: readonly Step[],
): ApplyResult {
  return applyBody(db, revision, steps);
}

function applyBody(
  db: MigrationDatabase,
  revision: string,
  steps: readonly Step[],
): ApplyResult {
  if (db.version === revision) return "noop";
  const saved = db.snapshot();
  try {
    for (const step of steps) {
      if (step.fail) throw new Error(`statement failed: ${step.sql}`);
      applyStep(db, step.sql);
    }
    db.version = revision;
    return "applied";
  } catch (err) {
    db.restore(saved);
    throw err;
  }
}

function applyStep(db: MigrationDatabase, sql: string): void {
  const create = sql.match(/^create table (\w+)$/);
  if (create) {
    const name = create[1];
    if (db.tables.has(name)) throw new Error(`duplicate table ${name}`);
    db.tables.add(name);
    return;
  }
  const add = sql.match(/^add column (\w+)\.(\w+)$/);
  if (add) {
    db.columns.add(`${add[1]}.${add[2]}`);
    return;
  }
  const drop = sql.match(/^drop column (\w+)\.(\w+)$/);
  if (drop) {
    db.columns.delete(`${drop[1]}.${drop[2]}`);
    return;
  }
  throw new Error(`unsupported statement: ${sql}`);
}

/** The previous image must still read the schema this revision produces. */
export function previousImageCanRead(
  columns: ReadonlySet<string>,
  required: readonly string[],
): boolean {
  return required.every((column) => columns.has(column));
}
