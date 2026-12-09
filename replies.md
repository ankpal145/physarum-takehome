# Replies

Send these three on the existing thread, in order. Paste the body of each reply into the email. There are no attachments.

Read against ABCA `681770d5095e21c805d9678d94a9b2ccdc8b8e03` and the agentic platform `d94cc2fe58f530e47a1c51e032fa30f269690198`.

## Reply 1. Understand the systems

Hi Gaurav,

Update 1.

### U1. Add a health-check endpoint

`bgagent submit --repo owner/X --task "add a health-check endpoint"` sends `POST /v1/tasks` with `workflow_ref: coding/new-task-v1`.

`cli/src/commands/submit.ts` calls the route in `cdk/src/constructs/task-api.ts`. The handler is `cdk/src/handlers/create-task.ts`, which calls `cdk/src/handlers/shared/create-task-core.ts`.

Policies and budget run before the row is stored.

1. `checkBudgetAdmission` reads the budget table first. Over the hard stop, the handler returns 429 and writes nothing.
2. `ApplyGuardrail` screens the text. A block returns 400. A Bedrock error returns 503.
3. The handler then `PutItem`s a `TaskRecord` with status `SUBMITTED`. A repeated `Idempotency-Key` returns the existing task.

The queue is a status on that row.

1. `create-task-core.ts` invokes the orchestrator with `InvocationType: Event` and payload `{ task_id }`.
2. `admissionControl` in `cdk/src/handlers/shared/orchestrator.ts` increments `active_count`. `agent.ts` sets the cap at 10 and passes that into the orchestrator and the pickup.
3. At the cap, the row goes `SUBMITTED` to `QUEUED` and the slot is not held (`cdk/src/constructs/task-status.ts`).
4. `cdk/src/constructs/admission-queue-pickup.ts` is an EventBridge rule, rate 1 minute, targeting `cdk/src/handlers/reconcile-admission-queue.ts`. It queries `StatusIndex` for `QUEUED`, flips `QUEUED` to `SUBMITTED`, and invokes the orchestrator again. It has read-only access to the concurrency table.
5. A row still `QUEUED` after 86,400 seconds becomes `FAILED`.

The guest is one machine per task. The repository default is AgentCore. The workflow `agent/workflows/coding/new-task-v1.yaml` is `clone_repo`, `hydrate_context`, `run_agent`, `verify_build`, `ensure_pr`. Cedar modules `builtin/hard_deny` and `builtin/soft_deny` apply inside the guest. ECS (`ecs:RunTask`, `clientToken` `taskId`, `assignPublicIp` `DISABLED`) and Lambda MicroVM are additional backends.

Tenant rows go through `cdk/src/constructs/agent-session-role.ts`. The guest assumes it with tags `{user_id, repo, task_id}`, and DynamoDB allows the item only when `dynamodb:LeadingKeys` equals `task_id`. In `agent.ts` the DNS firewall is constructed with `observationMode: true`.

The pull request is opened in the guest. `ensure_pr` with `strategy: create` runs `gh pr create` (`agent/src/post_hooks.py`). `agent/src/runner.py` exports `GITHUB_TOKEN` before that. `finalizeTask` decrements `active_count`. `GET /tasks/{id}` returns `pr_url`.

If the async invoke throws, create-task logs `task.admitted.orchestrator_invoke_failed` and still returns the task. The row stays `SUBMITTED`. `cdk/src/handlers/reconcile-stranded-tasks.ts` fails `SUBMITTED` and `HYDRATING` after 20 minutes, and `AWAITING_APPROVAL` after 2 hours. It leaves `RUNNING` to `pollTaskStatus`, which uses `agent_heartbeat_at`. On a total failure it logs `RECONCILER_TOTAL_FAILURE` and returns. A durable execution that stops polling a `RUNNING` task leaves that row `RUNNING` until the 9-hour execution is recovered.

The comment in `cdk/src/constructs/orchestration-table.ts` that the construct is not instantiated is stale. `agent.ts` constructs `OrchestrationTable` and passes it to the Linear integration and the orchestration reconcilers. This CLI submit does not write that table.

### U2. A one-line change to agentic-chat

Example: change `agentic-chat`, then `POST /api/agentic-chat/invoke`.

A merge to `main` does not build or deploy. `.github/workflows/ecr-push.yml` triggers only on `workflow_dispatch`. The `push` and `pull_request` block is commented out. The job lists `docker/*/Dockerfile`. This commit has no `docker/` directory. Dockerfiles are at `src/agentic_platform/{agent,service}/<name>/Dockerfile`. `deploy/build-container.sh` requires a name and a type. The workflow calls it with the service name only. `IMAGE_TAG` is `latest`.

The path that reaches a pod is an operator running `deploy/deploy-application.sh`: `helm upgrade --install` of `k8s/helm/charts/agentic-service` with `k8s/helm/values/applications/agentic-chat-values.yaml`. There is no `--wait` and no `--atomic`. `templates/deployment.yaml` annotates the pod with `timestamp: now`, so every render rolls pods. The values file sets `tag: latest` and `pullPolicy: Always`.

Migrations are not in the chart. `alembic/env.py` runs them in a transaction. `deploy/run-migrations.sh` runs `alembic upgrade head` through the bastion. The Dockerfile starts uvicorn. A failed revision rolls back that revision only.

Terraform (`infrastructure/stacks/platform-eks` and `infrastructure/modules/postgres-aurora`) owns the VPC, EKS, Aurora (backup retention 7 days, AWS Backup kept 35 days), Redis, Cognito, the bastion, and the `agentic-platform-config` ConfigMap. Helm owns the Deployment, Service, Ingress, and ExternalSecret. `infrastructure/stacks/platform-agentcore` runs LiteLLM on ECS instead of EKS.

Once the pod is up, `src/agentic_platform/agent/agentic_chat/server.py` serves `POST /invoke`. `AuthMiddleware` checks a Cognito JWT. `verify_aud` is false. The model call goes to LiteLLM at `http://litellm.default.svc.cluster.local:80` with `LITELLM_KEY`. `templates/externalsecrets.yaml` copies that one key from Secrets Manager every 15 minutes into the pod Secret, and the Deployment loads it with `envFrom`. At this commit `agentic-chat` does not call `MemoryGatewayClient`. `TelemetryMiddleware` is not registered in `configure_middleware.py`. `/health` does not call LiteLLM.

### U3. One company, both systems

Share one Cognito user pool and keep two app clients. A chat token must not be accepted by the task API. Share Secrets Manager with separate KMS keys: the chat IRSA role cannot read the GitHub token, and the coding compute role cannot read `LITELLM_KEY`. Share one CUR, tagged `system=abca|agentic`. Leave ABCA on direct Bedrock.

Keep two VPCs. Task rows stay in DynamoDB. Chat sessions and pgvector stay in Aurora. The coding guest stays in the coding VPC. A namespace does not replace the session-tagged role, and it would put a shell in the cluster that holds Aurora.

The two watches: an unexpected `Allow` on `GetSecretValue` across the two prefixes, and the age of the oldest non-terminal task. An empty `QUEUED` query is the normal state, including when create-task is down.

### What I checked

- `admission-queue-pickup.ts`: EventBridge, 1 minute, read-only on the concurrency table.
- `agent.ts`: `observationMode: true`, `maxConcurrentTasksPerUser = 10`, `OrchestrationTable` passed into the reconcilers.
- `create-task-core.ts`: budget, then `ApplyGuardrail`, then the async invoke.
- `agent-session-role.ts`.
- `reconcile-stranded-tasks.ts`: `RECONCILER_TOTAL_FAILURE`, and the handler returns.
- `new-task-v1.yaml`: `ensure_pr` strategy `create`.
- `ecr-push.yml`, `deploy-application.sh`, `externalsecrets.yaml`, `deployment.yaml`, `configure_middleware.py`.

Regards,  
Ankur

## Reply 2. Design and extend

Hi Gaurav,

Update 2. Same commits as update 1. E1, then I1, then B3.

### E1. Ship a Helm change and a CDK change the same week

Each goes pull request, then staging, then production.

Today, ABCA's `.github/workflows/build.yml` runs on `pull_request` and is the required check. It does not deploy. `docs/design/DEPLOYMENT_ROLES.md` is a person running `cdk deploy` under six managed policies. The agentic platform's `ecr-push.yml` is `workflow_dispatch` only, tags `latest`, and calls `build-container.sh` with one argument. `deploy/deploy-application.sh` is `helm upgrade --install` with no `--wait` and no `--atomic`. Migrations are `deploy/run-migrations.sh` on the bastion. `templates/deployment.yaml` sets `timestamp: now`, so every upgrade rolls pods.

I would keep the ABCA build as the merge check and keep migrations out of the container entrypoint.

**Helm**

- Add `k8s/helm/values/staging` and `values/prod`. The image value is the digest CI pushed.
- Delete the timestamp annotation. Set `revisionHistoryLimit: 10` and `RollingUpdate` `maxUnavailable: 0`.
- A pre-upgrade hook Job, `backoffLimit: 0`, runs `alembic upgrade head` under a Postgres advisory lock in `alembic/env.py`.
- Before production, restore the previous snapshot into a scratch database, upgrade it, and start the previous image against it. If that image cannot read the new schema, the release stops.
- Production is a GitHub Environment with a required reviewer. The command is `helm upgrade --install --wait --atomic --timeout 10m`, staging first, then production, same digest.
- A concurrency group `deploy-agentic-prod` with `cancel-in-progress: false` stops two merges from migrating at once.
- `--atomic` rolls the Deployment back. It does not roll the schema back. That is why the old-image check exists.

**CDK**

- On the pull request, `cdk synth` and `cdk diff` against staging, posted as a comment. A diff that changes the session role, the DNS firewall mode, a table removal policy, or the NAT count is called out at the top.
- Apply staging with the same six-policy shape, then one `bgagent submit` of "add a health-check endpoint" against a fixture repo must reach `COMPLETED` with a `pr_url`. A `SUBMITTED` row older than 20 minutes is a failed deploy.
- Production is the same template, a human approval, and a different role. CloudFormation rolls back a failed update. A successful update that breaks tasks is fixed by redeploying the previous SHA.
- That works when the change is expandable: a new attribute is optional on read, the way `build_passed` treats absence as success in `orchestration-reconcile.ts`, and `TaskTable` has `RemovalPolicy.RETAIN` so the rollback does not drop it.
- `cdk deploy` of production stays off merge to `main`.

### I1. The guest running that task

The guest running "add a health-check endpoint" is executing untrusted code from the repo it cloned.

The guest is already one machine. AgentCore is a Firecracker microVM. ECS is one Fargate task per ABCA task. Lambda MicroVM is one microVM per task with `NO_INGRESS`. Another VM leaves the credential path as it is.

`AgentSessionRole` scopes DynamoDB to the `task_id` tag and does not allow `Scan`. Attachments are under the `user_id` prefix, so two tasks of the same user share it. If `AssumeRole` fails, Bedrock falls back to the compute role, which every guest on that backend shares (`agent-session-role.ts`). `runner.py` puts the repo GitHub token in `GITHUB_TOKEN`. `agent.ts` passes `observationMode: true`, so the DNS firewall logs and still resolves.

Change the credential path:

1. The guest's only AWS credentials are the assumed session. If assume-role fails, the task fails. A task on the shared compute role is a wider failure than a task that fails closed.
2. The long-lived GitHub token stays readable by the orchestrator only. The orchestrator mints a short-lived token for that repo and puts that in the payload. The guest role does not get `secretsmanager:GetSecretValue`.
3. Hydration copies this task's attachments onto a `task_id` prefix, and the session policy matches that prefix.
4. This change leaves `observationMode` as it is. Flipping it fails tasks that succeed today, so that is a later change after the query logs are clean.

At ten times the tasks, the cost is Bedrock tokens and Fargate-seconds. `docs/design/COMPUTE.md` already runs read-only work at 2 vCPU / 8 GB and coding work at 4 vCPU / 16 GB. A new IAM role per task hits the account role quota. One `AgentSessionRole` stays. Forcing ECS repos onto a microVM drops the repos that are on ECS because the image does not fit AgentCore's 2 GB limit.

The test that locks it: task A's session credentials `GetItem` on task B's key is `AccessDenied`, and `GetObject` on `attachments/<other task>/` is `AccessDenied`. An assume-role error does not call Bedrock with the compute role.

### B3. Task B waits on task A

Task A is "add the column". Task B is "add an API endpoint that uses the new column". B must not start until A has finished, and B must branch from A's branch. This has to work for a CLI task. Today it works for a Linear or Jira parent.

The graph already exists. `OrchestrationTable` is PK `orchestration_id`, SK `sub_issue_id`, with `depends_on`, `child_status`, `child_task_id`, and `child_branch_name`. `agent.ts` constructs it. `orchestration-reconcile.ts` treats a predecessor as finished only when the task is `COMPLETED` and `build_passed` is not false. A pull request that opened with a red build does not release B. `CANCELLED`, `TIMED_OUT`, and `FAILED` mark the node failed and skip dependents.

`orchestration-release.ts` claims the row first: conditional update `blocked` or `ready` to `releasing`, and only the winner calls `createTaskCore`. The idempotency key uses an underscore. A hash is a 400 and the child never starts. On a retry the key is salted with the previous `child_task_id`, so it does not replay the dead task. The file header still describes the older create-then-flip order. The function body is the current one. `base_branch` is passed as `orchestration_base_branch`. Roots use `main`.

Extend that table.

- `POST /v1/tasks` gains optional `depends_on`. Create-task writes the node as `blocked` and does not invoke the orchestrator. An empty `depends_on` is a root and is invoked as today.
- The task item gains optional `orchestration_id` and `node_id`. Old items have neither, and current readers treat absence as "not in a graph".
- The SK stays `sub_issue_id`. An attribute `source` is `linear`, `jira`, or `api`.

"A is finished" stays `COMPLETED` and `build_passed` is not false. B's `base_branch` is A's branch, so B can start before a person merges A. A second value, `release_when: merged`, waits until `pr-outcome-sweep.ts` records the merge, and then B branches from the default branch. `merged` stays off by default. The hourly sweep is too slow to be the only signal.

Releasing B once is the existing conditional flip. Two releasers, one `createTaskCore`. If the orchestrator of a `RUNNING` A dies, B stays `blocked`. The stranded-task reconciler does not fail `RUNNING`. The sweep must not release B because the predecessor row is old. Cycles are rejected at create with a DFS on the partition, before any invoke.

The test that locks it: two concurrent releasers produce one `createTaskCore`. `COMPLETED` with `build_passed` false does not release. A retry after `failed` uses the salted key.

### What I checked

- `build.yml`, `ecr-push.yml`, `build-container.sh`, `deploy-application.sh`, `deployment.yaml`.
- `agent-session-role.ts`, and the `observationMode: true` call in `agent.ts`.
- `orchestration-release.ts`: the claim before `createTaskCore`.
- `orchestration-reconcile.ts`: `isSuccess`.
- `reconcile-stranded-tasks.ts`: `RUNNING` is out of scope.

Regards,  
Ankur

## Reply 3. Judge an AI answer

Hi Gaurav,

Update 3. Same files as the first two updates. J1, J3, and the reflection.

### J1. Build on merge, deploy to production, migrate in a start hook

The proposal: build and push on every merge to `main`, apply Helm straight to production, and run database migrations in a pod start hook.

What is right: the platform does skip migrations. `deploy/run-migrations.sh` is a bastion step, the chart has no hook, and a deploy can come up on the old schema. `ecr-push.yml` is `workflow_dispatch` only, so building on merge to `main` repairs the missing build.

What I would reject:

- **Production on every merge.** There is no staging cluster and no GitHub Environment. Whoever can push to `main` applies production. The chart tags `latest` (`build-container.sh`) and annotates the pod with `timestamp: now` (`deployment.yaml`), so a rollback of the Helm revision can pull the same broken image. Two merges produce two `helm upgrade`s of the same release name.
- **A start hook.** `replicaCount` is 1 in the sample values and will not stay 1. Every new pod would run `alembic upgrade head`. `alembic/env.py` wraps one revision in a transaction and does not take an advisory lock. A migration that fails on its second statement rolls that revision back and crashes the pod. If the timestamp annotation has already replaced the old pods, nothing is serving. `helm rollback` does not roll the schema back.

Three checks before I would trust a revised design:

1. Two copies of the migration Job against one empty Postgres. Exactly one applies each revision. `alembic_version` is `head`. A duplicate-table error fails the test.
2. A migration that throws on the second statement. After the failure, the first statement is not visible, the previous pods are still Ready, and `helm history` shows the new revision as failed.
3. Two merges, 30 seconds apart. The second waits on a concurrency group. It does not start a migration while the first Job is running. After both finish, the running image digest is the second commit.

What I would keep is a build on merge to `main`, tagged with the git SHA and the digest, calling `build-container.sh` with the service name and the type. The rest follows update 2: staging first, the same digest promoted behind an Environment, `helm upgrade --wait --atomic`, and one pre-upgrade Job with a Postgres advisory lock.

### J3. All healthy, pods Running, queue empty

The proposal: an agent adds monitoring and reports all healthy, pods Running, queue empty. Tasks have been sitting for an hour because a reconciler is failing, and the queue is empty because intake is broken.

An empty `QUEUED` query is the normal state. `AdmissionQueuePickup` fills `QUEUED` only when a user is over `maxConcurrentTasksPerUser` (10, from `agent.ts`). Empty is also what you see when the CLI cannot reach the API, when budget admission rejects everyone, and when the pickup has been failing rows at the 24-hour backstop.

`reconcile-stranded-tasks.ts` logs `RECONCILER_TOTAL_FAILURE` when every candidate throws, and the handler returns. Lambda's error metric stays at zero. The slots stay wedged. The reconciler leaves `RUNNING` and `FINALIZING` to `pollTaskStatus`. A row `RUNNING` for an hour, with the durable execution dead, is invisible to that sweep. Pods Running in the chat cluster do not drain the coding fleet.

`/health` on the agent Deployment is a process check. It does not call LiteLLM. `TelemetryMiddleware` is not registered, so a wrong answer at 15:10 IST yesterday cannot be reconstructed from a span. ExternalSecret refreshes `LITELLM_KEY` every 15 minutes. A pod that has not been rolled still passes `/health` with a stale key, or with the Secret missing.

For a coding task stuck for an hour I would `GetItem` the task (`status`, `updated_at`, `agent_heartbeat_at`, `session_id`). If it is `SUBMITTED` or `HYDRATING` and older than 20 minutes, I look for `RECONCILER_TOTAL_FAILURE` before ECS. If it is `RUNNING`, I look at the durable execution for that `task_id`.

I would reject a design whose only series are pod phase and queue depth, and any alarm on "queue empty" or "all pods Running". The alarms that mean work is stuck are the age of the oldest task in `SUBMITTED`, `HYDRATING`, or `RUNNING`, create-task 5xx, the orchestrator error alarm, and `RECONCILER_TOTAL_FAILURE`.

### Reflection

I started from the brief's picture of a queue in front of an isolated guest that returns a pull request. For "add a health-check endpoint", the queue is the `QUEUED` status, drained by an EventBridge rule, and it is used when the user is already at 10 tasks. The default guest is AgentCore. The pull request is opened by `gh` inside that guest. The isolation hole is the shared compute role and the GitHub token in the guest. An empty `QUEUED` query is what intake looks like when intake is down.

### What I checked

- The budget and guardrail order, and the invoke-failure log, in `create-task-core.ts`.
- `reconcile-stranded-tasks.ts`: the log line and the return.
- `admission-queue-pickup.ts`.
- `deployment.yaml`: `/health` and the timestamp annotation.
- `configure_middleware.py`.
- `externalsecrets.yaml`: `refreshInterval: 15m`.
- `build-container.sh`, `deploy-application.sh`.

### Prompts

Cursor, one chat. These are the prompts for the three updates, in the order I used them.

1. Read the take-home against ABCA `681770d5095e21c805d9678d94a9b2ccdc8b8e03` and the agentic platform `d94cc2fe58f530e47a1c51e032fa30f269690198`. Every answer needs a concrete example. Keep it short, and cite the file that proves it. Code is optional.
2. Trace one task, "add a health-check endpoint", from `bgagent submit` to the pull request. Cover the budget check, the guardrail, the queue, the guest, and who opens the pull request.
3. Trace a one-line change to `agentic-chat` from git to `POST /api/agentic-chat/invoke`. Include the workflow, the Helm command, where migrations run, and how `LITELLM_KEY` reaches the pod.
4. Design one production environment for both systems. Say what is shared, what stays separate, and the two things to watch first.
5. For the same week, ship a Helm change and a CDK change through a pull request, then staging, then production. Say what is missing today and what the rollback does to the schema.
6. Isolate the guest that runs "add a health-check endpoint". Start from the session role, the GitHub token, and the attachment prefix. Say what happens at ten times the tasks.
7. Make task B, "add an API endpoint that uses the new column", wait until task A, "add the column", has finished, and branch B from A's branch. This has to work for a CLI task. Use the orchestration table that already exists.
8. Judge this proposal: on every merge to main, build the image, apply Helm to production, and run migrations in a pod start hook. Say what is right, what to reject, and three checks before trusting a revised design.
9. Judge this report: all healthy, pods Running, queue empty, while coding tasks have been sitting for an hour and the queue is empty because intake is broken. Say what to look up first, and which alarms are worth having.
10. Check the answers against `admission-queue-pickup.ts`, `agent.ts`, `ecr-push.yml`, `deploy-application.sh`, `orchestration-release.ts`, and `reconcile-stranded-tasks.ts`. At the end of each update, list the files that were opened and the claim each one supports.

Regards,  
Ankur
