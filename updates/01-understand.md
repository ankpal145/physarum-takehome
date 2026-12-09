# Update 1. Understand the systems

Read against ABCA `681770d5095e21c805d9678d94a9b2ccdc8b8e03` and the agentic platform `d94cc2fe58f530e47a1c51e032fa30f269690198`.

## U1. One task through ABCA

Command: `bgagent submit --repo owner/X --task "fix the typo in the README"`.

The CLI (`cli/src/commands/submit.ts`) sends `POST /v1/tasks` with `workflow_ref: coding/new-task-v1`. Auth is a Cognito bearer token, or `BGAGENT_API_KEY`. An optional `Idempotency-Key` header is forwarded (`cli/src/api-client.ts`). The route is the `POST` method on the `tasks` resource in `cdk/src/constructs/task-api.ts`, stage name `v1`, Lambda `cdk/src/handlers/create-task.ts`, which delegates to `cdk/src/handlers/shared/create-task-core.ts`.

`AgentStack` (`cdk/src/stacks/agent.ts`) owns the resources below. Create-task does not send a queue message.

### Order

1. **API Gateway + create-task Lambda.** The handler resolves the workflow, checks the repo is onboarded (`Repo` table, written at deploy time by the Blueprint constructs), checks model and input shape, and reads `IdempotencyIndex` on the task table before it spends budget. A repeated key returns the existing task. A conflicting duplicate returns 409.

2. **Budget read, then the task row.** `checkBudgetAdmission` reads `cdk/src/constructs/budget-table.ts`. Over the hard stop, create fails and nothing is stored. Under it, the handler `PutItem`s a `TaskRecord` with `ConditionExpression: attribute_not_exists(task_id)` and status `SUBMITTED`. A best-effort `task_created` event goes to the task-events table. Budget is not incremented here. Spend is rolled up later, when the task reaches a terminal status.

3. **Orchestrator invoke.** For `SUBMITTED`, create-task calls `lambda:Invoke` with `InvocationType: 'Event'` on the orchestrator alias (`create-task-core.ts`, the block commented "Async-invoke the orchestrator"). The payload is `{ task_id }`. If that invoke throws, the handler logs `task.admitted.orchestrator_invoke_failed` and still returns the created task. The row sits in `SUBMITTED` until something else notices.

4. **Admission.** The orchestrator (`cdk/src/constructs/task-orchestrator.ts`, handler `cdk/src/handlers/orchestrate-task.ts`) is a durable execution: 60-second Lambda slices, 9-hour wall clock, 14-day retention. Its first step is `admissionControl` in `cdk/src/handlers/shared/orchestrator.ts`, which conditionally increments `active_count` on `cdk/src/constructs/user-concurrency-table.ts`. The stack passes `maxConcurrentTasksPerUser = 10` from `agent.ts` into the orchestrator and the pickup, so the construct-level default of 3 on the orchestrator is not the deployed value. If the user is at the cap, the orchestrator moves the row `SUBMITTED → QUEUED` and returns. No concurrency slot is held while the row is `QUEUED` (`cdk/src/constructs/task-status.ts`).

5. **Admission pickup.** `cdk/src/constructs/admission-queue-pickup.ts` is an EventBridge rule, rate 1 minute, targeting `cdk/src/handlers/reconcile-admission-queue.ts`. It queries `StatusIndex` (`status = QUEUED`, sort `created_at`) and, after a read-only capacity check, conditionally flips `QUEUED → SUBMITTED` and invokes the orchestrator again with a fresh `queue_pickup_id`. The pickup does not write `active_count`. A lost race re-queues. A row still `QUEUED` after `QUEUE_MAX_AGE_SECONDS` (24 hours) becomes `FAILED`.

6. **Preflight and hydration, still on Lambda.** After the slot is taken, `preflight.ts` checks GitHub reachability and repo permission. Then `SUBMITTED → HYDRATING`: issue body, memory, attachments, guardrail on the assembled prompt. The workflow `agent/workflows/coding/new-task-v1.yaml` is `clone_repo → hydrate_context → run_agent → verify_build → ensure_pr`.

7. **Compute.** `resolveComputeStrategy` picks `agentcore`, `ecs`, or `lambda-microvm` from the repo's `compute_type`, else the first entry of `DEPLOYED_COMPUTE_TYPE`. The repository default is AgentCore. ECS and Lambda MicroVMs are additional backends (`docs/design/COMPUTE.md`). `HYDRATING → RUNNING` happens in the `start-session` step, which stores `session_id` and `compute_type` on the row.
   - AgentCore: one Firecracker session per task.
   - ECS: `ecs:RunTask` in `cdk/src/handlers/shared/strategies/ecs-strategy.ts`, `clientToken: taskId`, `awsvpc` with `assignPublicIp: DISABLED`. The cluster is `cdk/src/constructs/ecs-agent-cluster.ts`. Coding workflows use the build task definition (default 4 vCPU / 16 GB). Read-only workflows use the planning definition (2 vCPU / 8 GB).
   - Lambda MicroVM: `RunMicrovm` with `clientToken = taskId` (`cdk/src/constructs/lambda-microvm-compute.ts`).

8. **The pull request is opened inside the guest, not by the orchestrator.** `agent/src/pipeline.py` runs the post-hook `ensure_pr`. `agent/src/post_hooks.py` pushes the branch and runs `gh pr create`. `agent/src/runner.py` exports `GITHUB_TOKEN` and `GH_TOKEN` into the guest environment before that. The agent then calls `task_state.write_terminal` with `pr_url` (`agent/src/task_state.py`).

9. **Finalization.** The orchestrator polls the task row until the status is terminal (`waitForCondition` / `pollTaskStatus`). `finalizeTask` stamps TTL, writes `task_completed`, decrements `active_count`, and deletes the ECS or MicroVM payload object. `GET /tasks/{id}` returns `pr_url`.

10. **After the PR exists.** The task-table stream (`LATEST`, terminal records only) drives `cdk/src/constructs/orchestration-reconciler.ts`: budget rollup, scoreboard, and, if this task is a child in a multi-issue graph, release of the next child. `cdk/src/constructs/pr-outcome-sweep.ts` runs hourly and records whether that PR later merged or closed. It does not create the PR.

### Where state lives

The task lifecycle is the item in `cdk/src/constructs/task-table.ts` (PK `task_id`). Statuses, from `task-status.ts`:

`PENDING_UPLOADS`, `QUEUED`, `SUBMITTED`, `HYDRATING`, `RUNNING`, `AWAITING_APPROVAL`, `FINALIZING`, `COMPLETED`, `FAILED`, `CANCELLED`, `TIMED_OUT`.

`cdk/src/constructs/orchestration-table.ts` is a different table: PK `orchestration_id`, SK `sub_issue_id`, one row per node in a parent/sub-issue DAG, with `depends_on`, `child_status`, `base_branch`, and `child_task_id`. A plain CLI submit does not write it. The comment in that file says the construct is not instantiated. That comment is stale: `agent.ts` constructs it and passes `orchestrationTable.table` into the Linear integration and the orchestration reconcilers.

### If compute dies halfway

| What died | Who notices | What happens |
| --- | --- | --- |
| Create-task's async invoke fails. Row stays `SUBMITTED`. | `StrandedTaskReconciler` (`cdk/src/constructs/stranded-task-reconciler.ts`), EventBridge every 5 minutes. | `SUBMITTED` or `HYDRATING` older than 20 minutes, or `AWAITING_APPROVAL` older than 2 hours, is conditionally set to `FAILED` and the concurrency slot is released. |
| Guest dies after `RUNNING`. | The orchestrator's own `pollTaskStatus`, using `agent_heartbeat_at` (`cdk/src/handlers/shared/agent-heartbeat.ts`, stale after 240 seconds past a 120-second grace). | The durable execution marks the task `FAILED` or `TIMED_OUT` and finalizes. The stranded-task reconciler deliberately ignores `RUNNING` and `FINALIZING`. |
| Durable orchestrator itself stops polling a `RUNNING` task. | Nothing on the 5-minute sweep. | The row stays `RUNNING` and holds the concurrency slot until the 9-hour durable execution is recovered or an operator intervenes. This is the hole. |
| Concurrency counter drifts after a crash. | `ConcurrencyReconciler`, every 15 minutes. | Rewrites `active_count` to the number of rows in `SUBMITTED`, `HYDRATING`, `RUNNING`, `AWAITING_APPROVAL`, `FINALIZING`, with a conditional update on the value it read. |
| Child task in a DAG finishes and the stream event is lost. | `StrandedOrchestrationReconciler`, every 10 minutes. | Re-releases children whose predecessors have all succeeded, and resets a `releasing` row older than 10 minutes back to `ready`. |

`IterationHeartbeat` (every 2 minutes) only edits a "still working" comment. It does not change task status.

### What stops one task reading another

Three different boundaries, and they are not the same strength.

**Compute.** One guest per task: an AgentCore session, one Fargate task, or one MicroVM. Disk is ephemeral to that guest. `clientToken: taskId` stops a retried `RunTask` or `RunMicrovm` from starting a second guest.

**Credentials for tenant data.** There is one `AgentSessionRole` per stack (`cdk/src/constructs/agent-session-role.ts`), not one IAM role per task. The guest calls `sts:AssumeRole` with session tags `{user_id, repo, task_id}`. DynamoDB item actions are allowed only when `dynamodb:LeadingKeys` equals the `task_id` tag, and `Scan` is not granted. Trace and attachment objects are prefixed by `user_id`. Artifact objects are prefixed by `task_id`. The session lasts at most one hour because it is role chaining. That stops guest A from reading guest B's task row, provided guest A is actually using the session credentials.

**Network.** `cdk/src/constructs/agent-vpc.ts`: private subnets, one NAT by default, runtime security group egress TCP 443 only, gateway endpoints for S3 and DynamoDB, interface endpoints for ECR, Logs, Secrets Manager, Bedrock, STS, and X-Ray. `cdk/src/constructs/dns-firewall.ts` allowlists GitHub, npm, PyPI, and `*.amazonaws.com`, then a catch-all. `agent.ts` passes `observationMode: true`, so the catch-all is `ALERT`. The rule group is VPC-wide (per-repo allowlists are unioned), fail-open, and DNS-only. A direct IP connection does not consult it.

What that does not stop: the guest also has the compute role, and Bedrock on the session role fails open to that compute role if assume-role fails (`agent-session-role.ts`). `runner.py` puts the repo GitHub token in `GITHUB_TOKEN`. Attachment keys are scoped to `user_id`, so two tasks of the same user share a prefix. Every guest shares the NAT, the security group, and the DNS rule group.

## U2. A change to the agent service, then a chat request

Pinned commit `d94cc2f`. The service used here is `agentic-chat`.

### From merge to a pod

A merge to `main` does not build or deploy.

`.github/workflows/ecr-push.yml` triggers only on `workflow_dispatch`. The `push` / `pull_request` block is commented out, under a comment that the workflow is disabled. The job assumes `secrets.AWS_ROLE_ARN`, has `id-token: write` and `contents: read`, and discovers services by listing `docker/*/Dockerfile`. This commit has no `docker/` directory. Images live at `src/agentic_platform/{agent,service}/<name>/Dockerfile` and are built by `deploy/build-container.sh`, which requires two arguments (name and `agent` or `service`). The workflow calls it with one. `IMAGE_TAG` is hardcoded to `latest`.

The path that actually reaches a pod is an operator on the bastion:

1. `deploy/build-container.sh` pushes `agentic-platform-<name>:latest` to ECR.
2. `deploy/deploy-application.sh` runs `helm upgrade --install` of `k8s/helm/charts/agentic-service/` with `k8s/helm/values/applications/agentic-chat-values.yaml`. There is no `--wait` and no `--atomic`.
3. The chart's Deployment (`templates/deployment.yaml`) sets `replicas` from values (1 for this app), probes `/health`, and annotates the pod template with `timestamp: now`. Every render changes the pod spec, so every upgrade rolls pods. `agentic-chat-values.yaml` sets `tag: latest` and `pullPolicy: Always`.
4. The image reference is assembled in `templates/_helpers.tpl` from the `agentic-platform-config` ConfigMap (account and region, written by Terraform) plus the values file (repository and tag).
5. Service account annotation is the IRSA role from that same ConfigMap. Ingress is an internal ALB, path `/api/agentic-chat`.

**Rollback.** `k8s/AGENTS.md` documents `helm rollback`. Nothing in CI or `deploy-application.sh` runs it. The Deployment does not set `revisionHistoryLimit` or a strategy, so Kubernetes defaults apply (RollingUpdate, 10 revisions). A failed new pod fails readiness and the rollout stalls while old pods still serve, which is useful, except the `timestamp` annotation plus `:latest` means the previous Helm revision often points at the same moving tag. Rolling the chart back does not roll the schema back.

**Migrations.** `alembic/versions/` has two revisions: `cf7b9ef1aebd` creates `platform_user`, `ceb61c324258` creates session and memory tables and pgvector. `alembic/env.py` runs them in a transaction on the writer connection. They are invoked by `deploy/run-migrations.sh` (SSM port-forward through the bastion, then `alembic upgrade head`) or `deploy/run-migrations-on-bastion.sh`. The agent Dockerfile starts uvicorn. The chart has no migration hook and no init container. `DEPLOYMENT.md` calls out the failure mode: pods come up and the schema was never migrated. Two operators running the script together have no lock in the repo. A failed revision rolls back that revision's transaction. A later revision that already committed stays committed.

### What can go wrong at each step

| Step | Failure |
| --- | --- |
| Workflow dispatch | Discovers no services, or calls the build script with the wrong arity, so nothing is pushed. A green "summary" job can still be reported. |
| Push `:latest` | Two builds in the same hour overwrite the tag. A rollback has no digest to return to. |
| `helm upgrade` without `--atomic` | A bad chart is recorded as a successful release even if the new pods never become ready. The timestamp annotation rolls pods that did not need to roll. |
| ExternalSecret | If the ConfigMap lookup is empty at render time, `externalsecrets.yaml` emits nothing. The Deployment still references `<app>-agent-secret`. The pod stays pending or crash-loops, and `/health` never goes green. |
| Migration after the rollout, or skipped | New code reads columns the database does not have. Or the migration drops a column the previous pods still read, and there is no automatic way back. |
| Secret refresh | `refreshInterval: 15m`. A rotated `LITELLM_KEY` is stale in the pod for up to that long. The process stays Running. |

### Kubernetes and Terraform

**Terraform owns what outlives a container.** `infrastructure/stacks/foundation` is KMS and the VPC. `infrastructure/stacks/platform-eks` adds the EKS cluster, Aurora (`infrastructure/modules/postgres-aurora`, `backup_retention_period = 7`, a daily AWS Backup plan kept 35 days, enhanced monitoring, Performance Insights), ElastiCache Redis, Cognito (user pool, web client, M2M client), the bastion, IRSA roles, the LiteLLM secret in Secrets Manager, Parameter Store, and a `kubernetes` module that installs External Secrets, the ALB controller, the OTEL collectors, and the `agentic-platform-config` ConfigMap.

**Helm owns what changes with the image:** the agent Deployment, Service, Ingress, per-app ConfigMap, ServiceAccount, SecretStore, and ExternalSecret. OTEL is the exception, installed by Terraform, because the collectors and their IRSA roles have to exist before the apps.

That split matches the change rate. Replacing the Aurora engine version or the Cognito client is a planned infrastructure change with its own state and a blast radius of every app. Shipping a new agent image is a chart upgrade. Putting Aurora in Helm would tie the database's life to a chart revision. Putting the Deployment in Terraform would make an image bump a plan/apply.

There is a second stack, `infrastructure/stacks/platform-agentcore`, where LiteLLM runs on ECS Fargate instead of EKS. The assignment diagram shows one Kubernetes platform. The repo has both.

### A chat request once the pod is up

`src/agentic_platform/agent/agentic_chat/server.py` is FastAPI. Routes are `POST /invocations` and `POST /invoke`. The ALB sends `/api/agentic-chat/invoke`. `PathTransformMiddleware` strips the prefix.

Middleware, from `configure_middleware.py`: CORS, path rewrite, `AuthMiddleware`, `RequestContextMiddleware`. `AuthMiddleware` checks a Bearer token with `CognitoTokenVerifier` (JWKS from the pool in the ConfigMap). `verify_aud` is false. `ENVIRONMENT=local` skips verification and injects a mock user. The token is stored in a context var.

The agent does not call Bedrock. `LiteLLMGatewayClient` posts to `LITELLM_API_ENDPOINT` with `LITELLM_KEY`. For this app the values file sets `http://litellm.default.svc.cluster.local:80`. The chart default hostname `llm-gateway` is overridden there.

`MemoryGatewayClient` forwards the caller's JWT to `/api/memory-gateway`. The gateway takes the user id from the token (`caller_identity.py`), not from the body. At this commit, `agentic-chat` does not call that client. The gateway and the scoping exist. This particular agent does not use them on the invoke path.

`TelemetryMiddleware` exists under `src/agentic_platform/core/observability/` and is not added in `configuration_server_middleware`. The OTEL provider can export traces, metrics, and logs with trace and span ids when something constructs it. The request path as wired has no correlation-id middleware. CORS allows `X-Service-ID` and does not list a request id.

### How the secret gets into the pod

`templates/secretstore.yaml` is an External Secrets `SecretStore` of service `SecretsManager`, region from the ConfigMap, auth `jwt` using the workload service account (IRSA). `templates/externalsecrets.yaml` refreshes every 15 minutes and copies one property, `LITELLM_KEY`, from the secret ARN in `AGENT_LITELLM_SECRET_ARN`, into a Kubernetes Secret named `<app>-agent-secret`. The Deployment loads that Secret with `envFrom`. The key material is created by `infrastructure/modules/litellm` in Secrets Manager. Values files carry the ECR repository name and empty placeholders, not the key. The IRSA policy on the agent role allows `secretsmanager:GetSecretValue` on those ARNs.

## U3. One production environment for both

```mermaid
flowchart TB
  subgraph edge [Shared edge]
    IdP[Cognito user pool, separate app clients]
    CUR[Cost and usage, tagged system and team]
    SM[Secrets Manager, separate KMS keys]
    OTEL[OTEL collector per system, one trace backend]
  end

  subgraph chat [Chat platform, its own VPC]
    TF[Terraform: Aurora, Redis, EKS, bastion]
    Helm[Helm: agent, LiteLLM, memory gateway]
    TF --> Helm
  end

  subgraph coding [Coding fleet, its own VPC]
    APIGW[Task API, Lambda]
    DDB[Task table, concurrency, budgets]
    Guest[AgentCore by default, ECS or MicroVM when the repo needs it]
    APIGW --> DDB --> Guest
  end

  IdP --> Helm
  IdP --> APIGW
  SM --> Helm
  SM --> Guest
  Helm --> OTEL
  Guest --> OTEL
  Helm --> CUR
  Guest --> CUR
  Guest -->|model calls stay on Bedrock until the gateway has an error budget| Bedrock[Bedrock]
  Helm --> LiteLLM[LiteLLM]
  LiteLLM --> Bedrock
```

### What I would share

**Identity.** One Cognito user pool, two app clients (the coding CLI, the chat UI) plus a machine client for each system. A token minted for chat must not be accepted by the task API. ABCA already uses a pool on the task API. The platform already uses a pool and checks it in `AuthMiddleware`. Share the directory. Do not share the verifier's audience.

**Model access, at the billing boundary only.** ABCA calls Bedrock with session tags `{user_id, repo, task_id}` so CUR can split spend (`agent-session-role.ts`). The platform funnels every model call through LiteLLM. I would tag both with `system=abca|agentic` and `team`, and put the dollar budget where CUR already is. I would leave ABCA on direct Bedrock until LiteLLM has its own error budget. A gateway outage should not stop a coding fleet that does not need that hop, and a coding task's shell should not sit on the same network path as the chat database.

**Secrets store, not secret keys.** Both already use Secrets Manager. One account-level store is enough. Separate KMS keys and separate IAM prefixes: the chat IRSA role cannot `GetSecretValue` the GitHub installation secret, and the coding compute role cannot read `LITELLM_KEY` or the Aurora master secret. The platform already scopes the agent role to `agent_secret_arns`. Keep that shape and add the coding tokens beside it, not inside it.

**Observability pipeline, separate streams.** One trace backend, two collectors (the platform already installs OTEL via Terraform; ABCA already has X-Ray endpoints and a trace bucket with a 7-day lifecycle in `trace-artifacts-bucket.ts`). A required attribute `system` is cheap. A label per `task_id` is not: that stays on the span.

**Cost records.** One CUR, the ABCA budget table for per-user task caps, LiteLLM's own key budgets for chat. The units differ (a task versus a completion). Sharing one counter would make a chat spike queue coding work, or a coding run reject chat.

### What stays separate

Task rows, orchestration rows, and concurrency counters stay in DynamoDB in the coding account. Chat sessions, memory, and pgvector stay in Aurora. AgentCore Memory stays with ABCA. The memory gateway's caller-scoped rows stay with the platform. Mixing them would put arbitrary shell on the same network as the system of record for chat, and would make the Aurora RPO the RPO of the task table.

Networks stay two VPCs. The coding VPC is the one with a guest that runs untrusted commands and a NAT toward GitHub. The chat VPC holds Aurora, Redis, and the model key. Peer them only if a shared gateway is introduced, and then only to that endpoint.

### Where each workload belongs

| Workload | Place | Why |
| --- | --- | --- |
| Chat request and the memory gateway | EKS, the existing Helm chart | Short requests, rolling upgrade, ingress, a horizontal scale of stateless pods. The code is already FastAPI on that chart. |
| LiteLLM | EKS next to the agents on the platform-eks stack. The platform-agentcore stack's ECS service is the other, smaller shape. | It is a shared door with its own release. It should not be inside the coding guest. |
| Coding guest | AgentCore by default. ECS when the image cannot fit AgentCore's 2 GB limit. Lambda MicroVM when the task spends a long time in `AWAITING_APPROVAL` and suspend is worth it (`docs/design/COMPUTE.md`). | One Firecracker guest, up to 8 hours, a shell, a repo. The functions column in that doc is a poor fit because of the 15-minute cap. Lambda MicroVMs are not that column. |
| Create-task, pickup, reconcilers, orchestrator slices | Lambda, as built | The work is a conditional write or a 60-second slice. The 9-hour wait is durable execution state, not a container that should stay up. |
| Aurora, Redis, Cognito, VPC, the EKS cluster itself | Terraform | They change rarely and must survive a bad chart. |

I would not move the coding guest into the chat cluster. A Kubernetes namespace does not replace the session-tagged role, and it would put `gh` and a shell in the cluster that holds the database.

### The two risks I would watch first

**A shared credential or a shared network path.** The failure is a coding guest, or the role it can assume, reading the chat memory prefix or spending the chat model budget. First watches: IAM `AccessDenied` and the unexpected `Allow` on `GetSecretValue` across the two prefixes, CUR dollars grouped by `system`, and any flow from the coding VPC to the Aurora security group. Those should be zero.

**A shared control-plane outage that looks like two product outages.** Cognito, the single NAT in the coding VPC (`docs/design/ARCHITECTURE.md` already names this), or a LiteLLM release. First watches, as separate SLOs: Cognito token-failure rate, coding NAT and orchestrator error alarm (`task-orchestrator.ts` already defines one), LiteLLM 5xx, and ExternalSecret not `Ready`. I would page a person on those four. I would not page on "pods Running" or "admission queue empty". The admission queue is empty whenever nobody is over the concurrency cap, including when create-task is broken.

## What I verified myself

Opened and used: `task-status.ts`, `admission-queue-pickup.ts`, `create-task-core.ts` (the invoke block), `agent-session-role.ts`, `dns-firewall.ts`, `agent.ts` (the `observationMode: true` argument, `maxConcurrentTasksPerUser = 10`, and the four `orchestrationTable` wiring sites), `orchestration-table.ts` including the stale "not instantiated" comment, `ecs-strategy.ts` (`clientToken`, `assignPublicIp: DISABLED`), `runner.py` (the `GITHUB_TOKEN` export), `ecr-push.yml`, `build-container.sh`, `deploy-application.sh`, `externalsecrets.yaml`, `secretstore.yaml`, `deployment.yaml`, `agentic-chat-values.yaml`, `configure_middleware.py`, `postgres-aurora/cluster.tf` and `backup.tf`.

Rejected after reading:

- Figure 1's SQS admission queue. Admission is the `QUEUED` status plus the pickup rule.
- Figure 1's "ECS / microVM" as the place a task runs. That is one of the deployed backends. The default is AgentCore.
- The orchestration-table comment that the construct is synth-only. `agent.ts` passes the table into the reconcilers.
- Figure 2's GitHub Actions path as the thing that rolls the Helm release. The workflow is manual, and the Helm command is a script.
- A single concurrency default. The stack sets 10 everywhere it threads the prop. The leftover default of 3 matters only for a caller that forgets the prop.
