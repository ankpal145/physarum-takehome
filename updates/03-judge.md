# Update 3. Judge an AI answer

The snippets below are treated as an answer a tool gave. The judgment uses the same files as updates 1 and 2.

## J1. The proposed way to ship

> Add a GitHub Action that builds and pushes the image and applies the Helm release straight to production on every merge to main. Run database migrations automatically in a pod start hook so they never get skipped.

### What is right

The platform does skip migrations today. `deploy/run-migrations.sh` is a separate bastion step, the chart has no hook, and `DEPLOYMENT.md` says a deploy can come up on the old schema. Putting the migration on the release path is the right problem to solve.

The platform also does not build on merge. `ecr-push.yml` is `workflow_dispatch` only, and the `push` trigger is commented out. Building on merge to `main` is a reasonable fix for that.

### What is risky

**Production on every merge.** There is no staging cluster in the pipeline, and the workflow has no GitHub Environment. Whoever can push to `main` applies production. The current deploy role is whatever `secrets.AWS_ROLE_ARN` holds. A pull-request workflow with that secret, if someone later uncomments the `pull_request` block, would hand the production role to a pipeline that runs on untrusted code. Two merges landing together produce two `helm upgrade`s of the same release name. The chart tags `latest` (`build-container.sh`) and annotates the pod with `timestamp: now` (`deployment.yaml`), so both rolls move pods, and neither revision points at a digest you can return to.

**A start hook.** `replicaCount` is 1 in the sample values and will not stay 1. Every new pod would run `alembic upgrade head`. `alembic/env.py` wraps one revision in a transaction. It does not take the advisory lock the repo would need for two pods. A migration that fails on its second statement rolls that revision back and crashes the pod. If the previous pods are already gone (the timestamp annotation makes every upgrade a roll), nothing is serving while the new pods crash. Helm does not roll the schema back when someone later runs `helm rollback`. A dropped column stays dropped, and the previous image starts against a database it cannot read.

**Who can trigger it.** `workflow_dispatch` today is anyone allowed to run Actions. A merge-to-main deploy needs a protected Environment, an OIDC role that can `helm upgrade` this release and nothing else, and a different role from the one that can apply the Terraform in `infrastructure/stacks/platform-eks`. The bootstrap story in ABCA (`DEPLOYMENT_ROLES.md`) already makes this split for CDK. This proposal collapses it.

### Three checks I would require before trusting it

1. **Two pods, one database.** Start two copies of the hook against an empty Postgres at the same time. Exactly one applies each revision. The other waits or no-ops. `alembic_version` is `head`. The test fails if it sees a duplicate-table error or a version that moved twice.

2. **A migration that throws on the second statement.** After the failure, the first statement of that revision is not visible. The previous pods are still Ready and still taking traffic. `helm history` shows the new revision as failed. If the test has to kill the old pods to make the new ones start, the design is rejected.

3. **Two merges, 30 seconds apart.** The second deploy does not push a digest, and does not start a migration, while the first migration Job is running. The Actions run uses a concurrency group so the second waits. After both finish, the running image digest equals the second commit, and `alembic_version` is that commit's head.

### What I would keep, and what I would change

Keep a build-and-push on merge to `main`, tagged with the git SHA and the digest. That is the part of `ecr-push.yml` worth repairing (and it has to call `build-container.sh` with the service name and the type, against the Dockerfiles that actually exist).

Change the rest to the E1 shape. Staging first. The same digest promoted to production behind an Environment. `helm upgrade --wait --atomic`. The migration is one pre-upgrade Job with a Postgres advisory lock, not a start hook. A release whose new schema cannot serve the previous image does not ship.

## J3. "The dashboard is green"

> An agent adds monitoring and reports: all healthy, pods Running, queue empty. Meanwhile tasks sit unprocessed for an hour because a reconciler is failing silently, and the queue is empty because intake is broken, not because there is no work.

### What "all healthy" does not say

**Whether any task was accepted.** Create-task can return 500, or fail the orchestrator invoke and log `task.admitted.orchestrator_invoke_failed`, while every pod in the chat cluster is Running. Those pods are a different system. They do not drain the coding fleet.

**Whether the admission queue being empty means anything.** The queue is the `QUEUED` value on `StatusIndex`, filled only when a user is over `maxConcurrentTasksPerUser` (`admission-queue-pickup.ts`). An empty query is the normal state. It is also the state when the CLI cannot reach the API, when budget admission rejects everyone, and when the pickup has been failing rows into `FAILED` at the 24-hour backstop. Empty is not "caught up".

**Whether a reconciler is making progress.** `reconcile-stranded-tasks.ts` logs `RECONCILER_TOTAL_FAILURE` and, on a systemic DynamoDB error, does not throw. Lambda's error metric stays at zero. The sweep "succeeded". The slots stay wedged. The orchestration sweep has the same shape: per-item errors are logged and the invocation returns success.

**How old the oldest non-terminal task is.** A row in `RUNNING` for an hour is invisible to the 5-minute stranded-task reconciler, which ignores `RUNNING` and `FINALIZING` and leaves them to `pollTaskStatus`. If the durable execution is the thing that is dead, the heartbeat is not being judged, and pods being Running does not mention it.

**Whether a chat answer was produced.** `/health` on the agent Deployment is a process check (`deployment.yaml`). It does not call LiteLLM. `TelemetryMiddleware` is not registered in `configuration_server_middleware`. A wrong answer at 15:10 yesterday needs a span that contains the user, the model, and the prompt. A green pod has none of that. ExternalSecret can be holding a `LITELLM_KEY` that was rotated up to 15 minutes ago, or missing entirely, while a pod that has not been rolled still passes `/health`.

### What I would check, in order

For "a coding task has been stuck for an hour":

1. `GetItem` the task. Status, `updated_at`, `agent_heartbeat_at`, `session_id`, `compute_type`, the last error. One row answers more than the dashboard.
2. If the status is `QUEUED`, the pickup Lambda's last success and the row's `created_at` against `QUEUE_MAX_AGE_SECONDS`. If it is `SUBMITTED` or `HYDRATING` and older than 20 minutes, the stranded reconciler should already have failed it. If the row is still there, the sweep is the bug, and I look for `RECONCILER_TOTAL_FAILURE` before I look at ECS.
3. If the status is `RUNNING`, the heartbeat age and the durable-execution status for that `task_id`. That is the path `pollTaskStatus` owns.
4. The orchestrator error alarm, and the log line for a failed async invoke.
5. Cluster and VPC health. Pods Running, NAT, DNS firewall. Fifth, because the task row has usually already said which of those could matter.

For "the chat agent gave a wrong answer at 15:10 IST yesterday":

1. The ALB access log for that minute: status, latency, user, path `/api/agentic-chat/invoke`.
2. The trace for that request. If the collector has no span, I stop trusting the dashboard and keep going with logs.
3. The LiteLLM log on the same trace: model, the upstream error, which deployment.
4. The prompt and the tool calls. If the platform did not store them, the question cannot be answered from production data. I then reject the monitoring design, because "all healthy" claimed an answer the system cannot reconstruct.

### What would make me reject the design

- The only time series are pod phase and queue depth.
- An alarm fires on "queue empty" or "all pods Running". Those are not symptoms. An alarm on the age of the oldest task in `SUBMITTED`, `HYDRATING`, or `RUNNING`, on create-task 5xx, on orchestrator errors, on `RECONCILER_TOTAL_FAILURE`, and on ExternalSecret not `Ready`, is a symptom.
- A metric label includes `task_id`, `user_id`, or the raw repo name at org scale. Those belong on the span and the structured log. Metrics get `system`, `status`, `workflow`, and an error class.
- The agent that added the dashboard is the one who declared it sufficient, and the declaration is "healthy" with no attached query a person can re-run.

### Who watches

A person watches the four that mean work is stuck or a release is wrong: oldest non-terminal task age, create-task error rate, the orchestrator alarm, and a failed migration Job or a failed production deploy. The agent that shipped the dashboard is the wrong watcher for its own "all healthy". It just reported that while the reconciler was failing.

A second agent is enough when the alarm is specific and the action is read-only: fetch the task row, the last orchestrator log, and the ExternalSecret status, and post them. It is enough to propose "this `SUBMITTED` row is older than 20 minutes and the sweep logged `RECONCILER_TOTAL_FAILURE`". It is not enough to mark the incident resolved.

The same agent is enough for an action a person has already approved as a class, and that the agent cannot grade for itself. Retrying a single pickup invoke after the conditional write is one of those, once the row is known. Declaring the system healthy is not.

## Reflection

I started from the brief's picture of an SQS queue in front of an ECS guest. The pickup construct is an EventBridge rule over a DynamoDB status, and the default guest is AgentCore. That reverses the isolation answer: another microVM is not the hole, the shared compute role and the GitHub token in the guest are. It also reverses the dashboard answer. An empty queue is the concurrency overflow being empty, so a green "queue empty" tile is what intake looks like when intake is down. I would not ship either design the way I would have sketched them from the figure alone.

## What I verified myself

Re-read, for this update, the invoke-failure log in `create-task-core.ts`, the stranded reconciler's comment that `RUNNING` is out of scope, `admission-queue-pickup.ts` on what `QUEUED` means, `deployment.yaml` `/health`, `configure_middleware.py` (no `TelemetryMiddleware`), and `externalsecrets.yaml` (`refreshInterval: 15m`). The `RECONCILER_TOTAL_FAILURE` behaviour is the path described in `cdk/src/handlers/reconcile-stranded-tasks.ts`: a sweep that errors every item logs and returns, so the Lambda error count does not move.

Rejected from the tool's J1 answer: a pod start hook, deploy-to-production on merge, and `:latest` as a rollback handle. Rejected from the imaginary green dashboard: pod phase and queue depth as evidence that a coding task is moving or that a chat answer was produced.
