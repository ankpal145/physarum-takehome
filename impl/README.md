# Standalone implementation

This directory is not a fork of the AWS samples. It is the code behind the written answers: the pipeline and migration check (E1), the session policy (I1), the dependency release (B3), the three J1 checks, and the J2 rewrite of an insecure guest.

```bash
npm run test:code
```

| Path | What it is |
| --- | --- |
| `e1/workflows/deploy-agentic.yml` | Build on merge to `main`. Staging environment, then production. Same digest. `helm upgrade --install --wait --atomic`. Concurrency group so a second merge waits. |
| `e1/workflows/cdk-diff.yml` | `cdk synth` and `cdk diff` on the pull request. Production deploy is not on this workflow. |
| `e1/helm/` | Chart with `revisionHistoryLimit: 10`, `maxUnavailable: 0`, image by digest, and a pre-upgrade migration Job (`backoffLimit: 0`). No `timestamp` annotation. |
| `e1/migration.ts` | Advisory lock, transactional revision, rollback of a failed statement, and the previous-image schema check. |
| `e1/pipeline.ts` | Helm upgrade that leaves the running pods in place when the hook fails, and the task table kept with `RemovalPolicy.RETAIN`. |
| `i1/session.ts` | Session credentials only. Cross-task `GetItem` and `GetObject` are denied. `Scan` and `secretsmanager:GetSecretValue` are denied. Assume-role failure fails the task. GitHub token is repo-scoped and expires in an hour. |
| `b3/orchestration.ts` | `depends_on` on create. Claim `blocked\|ready` to `releasing` before creating the task. `COMPLETED` with `build_passed: false` does not release. Retry salts the idempotency key. A `#` in the key is a 400. Cycles are rejected. |
| `j1/checks.test.ts` | The three checks from the J1 answer. |
| `j2/rewrite.ts` | The insecure proposal (privileged, host network, shared PAT, wildcard IAM) and the rewrite. |
