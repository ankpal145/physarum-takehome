# Update 2. Design and extend

Same commits as update 1. E1, then I1, then B3.

## E1. Ship a change safely, in both deploy styles

Same week: a change to the agent service (Helm) and a change to the coding compute layer (CDK). Each goes pull request, then staging, then production. Production is a separate GitHub Environment with a required reviewer. The role that deploys production cannot `terraform destroy` and cannot `cdk destroy`.

### What the pipelines do today

**ABCA.** `.github/workflows/build.yml` runs on `pull_request`, `merge_group`, and `workflow_dispatch`. Workflow permissions are all `none`. The job `build (agentcore)` has `contents: read`, a 45-minute timeout, a local DynamoDB, and `mise run build` plus Jest. It is the required check the merge queue expects. `.github/workflows/security-pr.yml` is the fast required scan. `.github/workflows/security.yml` is the weekly full suite, including image scans, and it is not on the merge path. `.github/workflows/emulator.yml` is advisory. None of these assume a deploy role. `docs/design/DEPLOYMENT_ROLES.md` is the deploy path: a person runs `mise //cdk:bootstrap`, which installs six managed policies in place of `AdministratorAccess` on the CloudFormation execution role (Infrastructure, Application, Observability, and one compute policy per backend). `cdk deploy` then runs as that person. `docs/design/CI_BUILD_PERFORMANCE.md` is about how long `build` takes, not about a delivery pipeline.

**Agentic platform.** `.github/workflows/ecr-push.yml` is `workflow_dispatch` only. It looks for `docker/*/Dockerfile`, which this commit does not have, and it calls `deploy/build-container.sh` with one argument when the script requires two. The script tags `latest`. `deploy/deploy-application.sh` is `helm upgrade --install` with no `--wait` and no `--atomic`. Migrations are `deploy/run-migrations.sh` on the bastion, disconnected from the chart.

### What is missing before I would call either safe

| Gap | Why it matters |
| --- | --- |
| No staging account or cluster | The first apply of a compute-layer change is production. |
| No `cdk diff` on the pull request | A reviewer cannot see that a task-definition change also replaces the NAT or the session role. |
| No image digest | `:latest` plus `pullPolicy: Always` means a rollback of the Helm revision can pull the broken image again. |
| Migrations are a manual script, and the chart rolls pods on every render (`timestamp: now` in `deployment.yaml`) | Schema and code move in an undefined order. Two operators can migrate at once. |
| Prod deploy is whoever has the AWS role or the bastion | `DEPLOYMENT_ROLES.md` already narrowed the execution role. CI has not grown a second, narrower role that can deploy only staging. |
| Orchestration and task tables default to `RemovalPolicy.DESTROY` (`orchestration-table.ts`) | A rollback that deletes the table is not a rollback. Production needs `RETAIN` and point-in-time recovery, which the table already enables by default. |

I would keep the ABCA build as the required merge check. It already runs the CDK tests against DynamoDB Local, and it already refuses to hold `id-token` or `contents: write`. I would keep the six bootstrap policies. I would keep migrations out of the container entrypoint.

### Helm: staging, a migration check, rollback

Add `k8s/helm/values/staging/` and `k8s/helm/values/prod/` overlays on the same `agentic-service` chart. The image value becomes the full digest pushed by CI (`repo@sha256:…`), not `latest`. Delete the `timestamp` annotation. Set `revisionHistoryLimit: 10` and a `RollingUpdate` with `maxUnavailable: 0` so a bad pod does not take the only replica.

**Migration.** A Helm `pre-upgrade` hook Job, `backoffLimit: 0`, a dedicated service account that can reach Aurora and nothing else. The container runs `alembic upgrade head`. In `alembic/env.py`, take a Postgres advisory lock around `run_migrations` so two Jobs cannot apply at once. The Job runs against the staging database on the staging pipeline, and against production only in the production pipeline.

`deploy/run-migrations.sh` stays as the break-glass path. It stops being the normal path.

**Backward compatibility is the release gate.** Before production, CI restores the previous production snapshot into a scratch cluster (Aurora PITR is 7 days, and the AWS Backup plan keeps 35), runs `alembic upgrade head`, then starts the *previous* image and calls `/health` plus one read of `platform_user`. If the old image cannot run on the new schema, the migration is not expand/contract and the release stops. Expand in this release (add the column, code writes both). Contract in a later release (drop the old column) after the previous image is gone.

**Block the production Environment on all of:**

- unit tests and the image scan
- `helm template` diff reviewed as a pull-request comment
- the migration Job succeeded and the old-image check passed
- `helm upgrade --install --wait --atomic --timeout 10m` on staging, then the same command on production with the same digest
- ExternalSecret for `LITELLM_KEY` is `Ready` before the rollout (the chart currently emits no ExternalSecret when the ConfigMap lookup is empty, and the Deployment still references the Secret)
- a smoke call: `/health`, then one authenticated `/invoke` against LiteLLM in staging

`--atomic` rolls the Deployment back if the new pods do not become ready. It does not roll the schema back. That is why the old-image check exists, and why a destructive migration is a separate change with a window, not a hook.

**Two merges.** A GitHub Actions concurrency group `deploy-agentic-prod` with `cancel-in-progress: false`. The second merge waits. It deploys its own digest. It does not race the first Job for the advisory lock.

### CDK: validate before apply, roll back if it misbehaves

On the pull request, a job that already has the build's permissions plus a read-only staging role:

1. `cdk synth` for the stack under the intended `compute_types`.
2. `cdk diff` against staging, posted as a comment. A diff that changes the session role, the DNS firewall mode, a table's removal policy, or a NAT count is called out at the top of the comment.
3. The existing tests under `cdk/test/`, which `build.yml` already runs. The ones that lock this change are `cdk/test/constructs/agent-vpc.test.ts`, `cdk/test/stacks/agent.test.ts`, and the strategy tests under `cdk/test/handlers/shared/strategies/`. Add a test for the specific construct the change touches rather than a new framework.

Apply staging with the staging execution role (the same six-policy shape as `DEPLOYMENT_ROLES.md`, account-scoped). Then run one `bgagent submit` against a fixture repo and require a terminal `COMPLETED` with a `pr_url`. Watch the orchestrator error alarm that `task-orchestrator.ts` already defines, and the stranded-task reconciler's `RECONCILER_TOTAL_FAILURE` log. A green deploy with a `SUBMITTED` row older than 20 minutes is a failed deploy.

Production apply is the same template, the production Environment, a human approval, and the production execution role. CloudFormation rolls back a *failed* update on its own. A *successful* update that breaks tasks does not. The response is to redeploy the previous git SHA's synth output. That works only if the change was expandable:

- a new task attribute is optional on read (`build_passed` already treats "absent" as success in `orchestration-reconcile.ts`; follow that)
- a new Lambda is invoked beside the old one until the old one is drained
- table deletion protection and `RemovalPolicy.RETAIN` are already in place, so the rollback deploy does not drop `TaskTable`

I would not put `cdk deploy` of production on merge to `main`. The merge queue already gates the tests. The apply stays a deliberate Environment.

## I1. Isolate agent compute more strongly

### What is already isolated

A task runs as one guest. AgentCore is the default, and it is a Firecracker microVM. ECS is one Fargate task per ABCA task (`RunTask`, `clientToken: taskId`, private `awsvpc`, public IP off). Lambda MicroVM is one microVM per task, same token, `NO_INGRESS`, egress TCP 443. Disk does not survive the guest, except the MicroVM suspend image, which is that task's.

Tenant rows are isolated by the session policy, not by a second VM. `AgentSessionRole` allows DynamoDB item actions only when the leading key equals `aws:PrincipalTag/task_id`, and it does not allow `Scan`. S3 traces and attachments are under `user_id`. Artifacts are under `task_id`.

The security group allows TCP 443 and nothing else. The DNS firewall has an allowlist. In the stack as written, `observationMode: true`, so anything else is logged and resolved. The rule group is shared by every guest. `FirewallFailOpen` is on. A connection to a raw IP never asks DNS.

Cedar in the guest (`agent/src/hooks.py`, `agent/src/policy.py`) can deny a tool call, and it fails closed if the engine is down. That is a policy on the agent loop. It is not a boundary against a process that does not go through the hook.

### Blast radius if one guest is rogue

The guest can push to the repo whose token was placed in `GITHUB_TOKEN` (`agent/src/runner.py`). It can read every attachment under that `user_id`, including other tasks of the same user. If `AssumeRole` into the session role fails, the Bedrock credential helper falls back to the compute role, which is shared by every guest on that backend (`agent-session-role.ts` says this is deliberate so model calls keep working). It can open TCP 443 to any name that resolves, and in observation mode that is every name. It can spend the shared Bedrock quota. It cannot, with the session credentials alone, `GetItem` another task's row.

It does not need a second microVM to do any of that. AgentCore and Lambda MicroVM already give a per-task machine. ECS Fargate already gives a per-task Firecracker task. Another VM layer would bill a second guest for the same shell.

### The option I would take

**Per-task credentials, using the session role that already exists. Not a new IAM role object per task, and not a new VM.**

Four changes, all in the credential path the guest already has:

1. **The guest's only AWS credentials are the assumed session.** Remove the fail-open fallback to the compute role. If assume-role fails, the task fails. `StrandedTaskReconciler` and `pollTaskStatus` already move a guest that never becomes healthy to `FAILED` or `TIMED_OUT`. A task that runs with the shared compute role is worse than a task that fails.
2. **The long-lived GitHub token stays in Secrets Manager, readable by the orchestrator.** The orchestrator mints a short-lived installation token for that repo, contents and pull-request write, and puts that in the payload. `runner.py` still exports `GH_TOKEN`, but the value dies with the task and cannot be used against a different repo. The compute role keeps `secretsmanager:GetSecretValue`. The guest role does not receive it.
3. **Attachment reads move from the `user_id` prefix to the `task_id` prefix.** Hydration copies this task's objects onto the task prefix before the guest starts. The session policy then matches the DynamoDB condition: one task, one prefix.
4. **Leave the DNS firewall change out of this design.** Flipping `observationMode` to false is worth doing after the query logs are clean, and `docs/design/COMPUTE.md` already describes that rollout. It does not remove the token from the guest, which is the path that reaches another repo. I would do it as a follow-up, after this one, because a blocked DNS name fails tasks that today succeed, and I want that failure to be the only new failure in its own week.

### What I give up

Model calls stop when STS is degraded. Today they proceed on the compute role, unscoped, and still get billed. I am giving up that availability.

A guest can no longer `aws s3` a sibling task's trace to answer "what did yesterday's run do". The operator reads the trace bucket through the control plane (`get-trace-url` already exists). The agent does not.

An 8-hour task cannot hold a 1-hour GitHub token without a refresh. The session role is already capped at one hour and refreshed by `awsCredentialExport`. The GitHub token should refresh the same way, from the orchestrator, rather than by putting the installation secret back in the guest.

### At ten times the tasks

`docs/design/ECS_RIGHTSIZED_PLANNING.md` is about vCPU and memory, and it is the document that changes the cost answer. Read-only workflows already run on 2 vCPU / 8 GB. Coding workflows default to 4 vCPU / 16 GB with `MISE_JOBS=1`, because a fully parallel build of this repo was measured around 31 GB and a serialised one around 3 GB. Ten times the tasks is ten times Bedrock tokens and ten times Fargate-seconds. It is not ten times the isolation boundary.

A new IAM role per task does not survive that scale. Role creation is slow, the default quota is 1,000 roles per account, and the session-tag design already gives the leading-key condition without a new role. I would keep one `AgentSessionRole`.

A microVM per task is already the AgentCore and Lambda MicroVM behaviour. Forcing the ECS repos onto a microVM drops the repos that are on ECS because their image does not fit in 2 GB. I would not do that to buy an isolation property the session policy is supposed to provide.

Ten times the tasks does push STS `AssumeRole` rate. The mitigation is the existing one-hour session and its refresh, not a role per task. Alarm on assume-role throttling before raising the task count.

### Tests

- Extend the `AgentSessionRole` construct test so the guest policy has no `secretsmanager:GetSecretValue`, the leading-key condition is still present, and `Scan` is still absent.
- A unit test on the credential helper: assume-role error returns failure and does not call Bedrock with the compute role.
- A DynamoDB Local test already in `build.yml`: task A's session credentials `GetItem` on task B's key is `AccessDenied`. Add the same for `GetObject` on `attachments/<other task id>/…` and on `attachments/<same user, other task>/…`.
- An emulator case: two tasks, one repo token minted for task A, `gh` from that guest against a second fixture repo is denied.
- A synth test that `observationMode` is unchanged by this pull request, so the DNS follow-up cannot sneak in.

### What can go wrong

STS throttling at the new task rate fails tasks that would previously have fallen back to the compute role. Ship the fallback removal behind a stack flag. Alarm on assume-role errors for a week before turning the flag on in production.

A workflow that read another of the same user's attachments by convention breaks when the prefix narrows. Hydration has to copy every object the prompt references. The test is an attachment task, not only a typo task.

A short GitHub token that expires during `AWAITING_APPROVAL` (up to the approval window, and the stranded timeout is 2 hours) makes the resumed guest unable to push. Refresh on resume, in the same place the MicroVM resume path already rebuilds the payload.

Cedar still does not contain a process that skips the hook. This design does not claim it does. The remaining containment is the guest boundary plus the scoped token.

## B3. Run tasks with dependencies

Task B ("add an API endpoint that uses the new column") must not start until task A ("add the column") has finished, and B must branch from A's branch. This has to work for a CLI or API task. Today it works for a Linear or Jira parent with sub-issues.

### What already exists, and where this plugs in

The graph is `OrchestrationTable` (`cdk/src/constructs/orchestration-table.ts`), wired in `agent.ts`. One row per node: PK `orchestration_id`, SK `sub_issue_id`, attributes `depends_on`, `child_status`, `base_branch`, `child_task_id`, `child_branch_name`. GSIs `ChildTaskIndex` and `ChildBranchIndex`.

`cdk/src/handlers/shared/orchestration-reconcile.ts` decides the gate. `isSuccess` is task status `COMPLETED` and `build_passed !== false`. A pull request that opened with a red build does not release dependents. Any other terminal status marks the node `failed` and transitively marks dependents `skipped`. `computeRecoveryPlan` un-skips them if a later iteration of the failed node succeeds.

`cdk/src/handlers/shared/orchestration-release.ts` releases a child by flipping `blocked|ready → releasing` with a conditional write, and only then calling `createTaskCore`. The idempotency key is `orchestration_id + '_' + sub_issue_id`, and if the row already has a `child_task_id` the key is salted with that id. The file records why: a create-then-flip raced the stream reconciler against the sweep and opened two pull requests, and an unsalted retry key replayed the dead task so B never ran. `base_branch` is passed as `orchestration_base_branch` in the channel metadata. Roots use `main`.

The live trigger is the task-table stream into `orchestration-reconciler.ts`. The backstop is `stranded-orchestration-reconciler.ts` every 10 minutes, which also resets a `releasing` row older than 10 minutes to `ready`.

I would extend this, not add a second scheduler.

### Where the dependency is stored

**On the orchestration row. The task row stores only the pointer.**

`POST /v1/tasks` gains optional `depends_on: string[]` (existing task ids, or node ids in the same request) and `start_from: "predecessor_branch" | "default_branch"`. Create-task writes the caller's node as `blocked` and does not invoke the orchestrator. A task with an empty `depends_on` is a root: it is created as today and invoked as today. A batch create (A and B in one request) writes all the rows, then releases the roots.

The task item gains two optional attributes, `orchestration_id` and `node_id`. Old items have neither, and every current reader treats absence as "not in a graph". That is the schema-compatibility rule already used for `build_passed`.

I would not store the edge only on the ticket. A CLI task has no ticket, and the assignment asks for any task. I would not store the edge only as a list on the task item. The reconciler finds a node from a terminal `task_id` through `ChildTaskIndex`. A diamond ("all predecessors", which `computeReconcilePlan` already requires) needs the rows in one partition. A list attribute on the task item would mean a scan to find "who depends on A". DynamoDB item size is also the wrong place for a fan-in that grows.

The cost of the separate table is a second write and stream lag. The stranded sweep is already the answer to the lag. The SK attribute is named `sub_issue_id`. Renaming a DynamoDB key is a new table, so I would keep the name and treat the value as an opaque node id. Add an attribute `source: "linear" | "jira" | "api"` so the Linear discovery path can keep writing the same shape. Node ids from the API must match the idempotency-key alphabet `[A-Za-z0-9_-]` and keep `orch_<32> + '_' + node + '_' + ulid` inside 128 characters. The release file explains that a `#` in the key becomes a 400 and the child never starts.

### What "A is finished" means

**Default stays the current gate: `COMPLETED` and `build_passed` is not false. B's `base_branch` is A's branch.**

That matches the stacked-PR behaviour already in `orchestration-release.ts`. B can start before a human merges A. A green build is the signal that the column exists on the branch B will compile against.

Add `release_when` on the orchestration, default `green_pr`. The other value is `merged`. `merged` does not release on `COMPLETED`. It releases when `pr-outcome-sweep.ts` records a merge, and B's `base_branch` is then the default branch, not A's head. I would not make `merged` the default. It waits on a person, and the hourly sweep is too slow to be the only signal: the GitHub webhook processor should write the same outcome the sweep writes, and the sweep remains the backstop. `merged` also changes the restack story. `ChildBranchIndex` exists so a force-push of A's branch re-stacks B. A merged dependency does not need that.

`CANCELLED`, `TIMED_OUT`, and `FAILED` are not success. Dependents are `skipped`, as today. An abandoned A is a failed A.

### Releasing B once

No new scheduler. The stream reconciler releases. The 10-minute sweep re-releases a claim that got stuck.

The conditional flip to `releasing` is the lock. `createTaskCore`'s idempotency key is the second lock, and it has to be the salted form when a node is retried. A recovery (A failed, someone fixes A, A's new task completes) goes through `computeRecoveryPlan`, which already un-skips B, and then the same flip-then-create. B's new key includes A's new `child_task_id`, so it does not replay B's first, skipped, task.

**If the orchestrator of a `RUNNING` A dies.** B stays `blocked`. The stranded-task reconciler does not fail `RUNNING`. Only `pollTaskStatus` inside the durable execution does, and that poll is what died. I would add a max age on `blocked` rows whose predecessor task has a stale `agent_heartbeat_at` and no live durable execution, and fail that predecessor through the same conditional write the stranded-task reconciler uses. Until that exists, a dependency on a dead `RUNNING` task waits forever and the sweep will not save it. I would not have the sweep release B just because the predecessor row is old. Releasing onto a branch that never built is the failure `build_passed` is there to prevent.

**Cycles.** Reject at create. A DFS on the rows in the partition, before any invoke. Ticket discovery can assume the tracker is a DAG. The API cannot.

### Tests

- Extend `cdk/test/handlers/shared/orchestration-reconcile.test.ts`: an API node, a diamond that waits for both parents, `COMPLETED` with `build_passed: false` does not release, `CANCELLED` skips, a cycle is rejected by the create path.
- Extend the release tests: two concurrent releasers, one `createTaskCore`. A retry after `failed` uses the salted key and creates a new task. An unsalted key is asserted to be the bug, so nobody "simplifies" it back.
- `create-task-core`: a body with `depends_on` does not call `InvokeFunction`. A node id with `#` returns 400.
- Recovery: A fails, B is `skipped`, A's retry succeeds, B is released once and its payload `base_branch` is A's branch.
- A `release_when: merged` row stays `blocked` on `COMPLETED` and releases when the PR outcome is written, with `base_branch` equal to the default branch.

### What can go wrong

The idempotency GSI is eventually consistent. The release file says two releasers can both pass a read-then-write. The claim-before-create is the fix. A new API path that calls `createTaskCore` and then updates the row reintroduces two pull requests.

The stream starts at `LATEST`. A node that reaches a terminal status before the row is written is invisible to the live reconciler. Write the orchestration rows before any child can finish. The sweep covers the ones that still race.

A force-push of A's branch after B has started is the restack path, and it keys off `child_branch_name`. API-created nodes have to write that attribute when the guest reports the branch, or B keeps compiling against a branch tip that no longer exists.

A wide root fan-out (dozens of tasks with no predecessor) can blow the concurrency cap. The Linear path already throttles root release to the free slots (`agent.ts` comment on the integration). The API path should use the same throttle. Extra roots sit `ready` until the pickup-equivalent release runs. They should not be forced through as `FAILED`.

## What I verified myself

For E1 I read `build.yml` (triggers, permissions, the `build (agentcore)` job, local DynamoDB), the header of `DEPLOYMENT_ROLES.md`, `ecr-push.yml`'s trigger and the commented push block, `build-container.sh` (`IMAGE_TAG=latest`, two required args), `deploy-application.sh` (the helm command), `deployment.yaml` (the timestamp annotation and the probes), and `backup.tf` / `cluster.tf` for the 7-day and 35-day windows.

For I1 I read `agent-session-role.ts` (leading keys, the fail-open Bedrock note, the `user_id` attachment prefix), `dns-firewall.ts` and the `observationMode: true` call in `agent.ts`, `ecs-strategy.ts` (`clientToken`, `assignPublicIp`), and `runner.py` lines that export `GITHUB_TOKEN`. I used `COMPUTE.md` for the 2 GB image limit and the backend table, and `ECS_RIGHTSIZED_PLANNING.md` as reflected in the sizing table inside `COMPUTE.md` (4 vCPU / 16 GB build, 2 vCPU / 8 GB planning, `MISE_JOBS=1`).

For B3 I read `orchestration-reconcile.ts` (`isSuccess`, transitive skip, `computeRecoveryPlan`), the claim-before-create and the salted key in `orchestration-release.ts` (including the comment that `#` becomes a silent 400), and the stranded-task construct's statement that `RUNNING` is handled only by `pollTaskStatus`.

Rejected: a design that adds a second VM to a guest that is already a VM; a design that creates one IAM role per task at ten times the load; storing dependencies only on the Linear ticket; treating "PR opened" as "A is finished" when `build_passed === false` is already a failed gate.
