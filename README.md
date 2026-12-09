# Platform engineering take-home

Standalone code for the follow-up: the pipeline and migration check (E1), the session policy (I1), the dependency release (B3), the three J1 checks, and the J2 rewrite. It does not modify the AWS sample repositories.

The written answers are in `updates/`.

| Update | File |
| --- | --- |
| 1. Understand | [updates/01-understand.md](https://github.com/ankpal145/physarum-takehome/blob/main/updates/01-understand.md) |
| 2. Design and extend | [updates/02-design.md](https://github.com/ankpal145/physarum-takehome/blob/main/updates/02-design.md) |
| 3. Judge an AI answer | [updates/03-judge.md](https://github.com/ankpal145/physarum-takehome/blob/main/updates/03-judge.md) |

## Tests

Node 22 or newer. No install step and no environment variables.

```bash
npm run test:code
```

## Layout

[impl/README.md](impl/README.md) is the map of the directory.

| Piece | File |
| --- | --- |
| E1 deploy workflow | [impl/e1/workflows/deploy-agentic.yml](impl/e1/workflows/deploy-agentic.yml) |
| E1 pull-request diff | [impl/e1/workflows/cdk-diff.yml](impl/e1/workflows/cdk-diff.yml) |
| E1 chart | [impl/e1/helm/Chart.yaml](impl/e1/helm/Chart.yaml) |
| E1 migration | [impl/e1/migration.ts](impl/e1/migration.ts) |
| E1 upgrade behaviour | [impl/e1/pipeline.ts](impl/e1/pipeline.ts) |
| I1 session policy | [impl/i1/session.ts](impl/i1/session.ts) |
| B3 dependency release | [impl/b3/orchestration.ts](impl/b3/orchestration.ts) |
| J1 checks | [impl/j1/checks.test.ts](impl/j1/checks.test.ts) |
| J2 rewrite | [impl/j2/rewrite.ts](impl/j2/rewrite.ts) |

## Code that was read

| System | Commit | When (Asia/Calcutta) |
| --- | --- | --- |
| [sample-autonomous-cloud-coding-agents](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents/commit/681770d5095e21c805d9678d94a9b2ccdc8b8e03) (ABCA). The assignment does not pin this repo, so this is `main` at the time of reading. | [`681770d5095e21c805d9678d94a9b2ccdc8b8e03`](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents/commit/681770d5095e21c805d9678d94a9b2ccdc8b8e03) | 5 Dec 2026, 00:15 IST |
| [sample-agentic-platform](https://github.com/aws-samples/sample-agentic-platform/commit/d94cc2fe58f530e47a1c51e032fa30f269690198), the pinned commit. | [`d94cc2fe58f530e47a1c51e032fa30f269690198`](https://github.com/aws-samples/sample-agentic-platform/commit/d94cc2fe58f530e47a1c51e032fa30f269690198) | 5 Nov 2026, 01:39 IST |

No cloud account was used and nothing was deployed.
