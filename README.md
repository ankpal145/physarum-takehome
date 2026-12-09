# Platform engineering take-home

A reading app for the Physarum Software final-round assignment, plus the three markdown updates it renders. Each file under `updates/` can be pasted into the invitation thread as that update.

## Run it

```bash
npm install
npm run dev
```

The dev server listens on [http://127.0.0.1:43123](http://127.0.0.1:43123). `npm run build` then `npm start` runs the production server. No environment variables and no database.

## Code

`impl/` is a standalone implementation of the items the follow-up asked for code on. It does not modify the AWS sample repositories.

```bash
npm run test:code
```

See [impl/README.md](impl/README.md). E1 is the workflow, the Helm chart, and the migration check. I1 is the session policy. B3 is the dependency release. J1 is the three checks. J2 is the secure rewrite of a privileged guest.

## The updates

| Update | File | Questions |
| --- | --- | --- |
| 1. Understand | [updates/01-understand.md](updates/01-understand.md) | U1, U2, U3 |
| 2. Design and extend | [updates/02-design.md](updates/02-design.md) | E1, I1, B3 |
| 3. Judge an AI answer | [updates/03-judge.md](updates/03-judge.md) | J1, J3, reflection |

Infrastructure question chosen: **I1**, stronger isolation for agent compute.
Backend question chosen: **B3**, tasks with dependencies.
Judgment question chosen: **J3**, a green dashboard.

## Code that was read

| System | Commit | When (Asia/Calcutta) |
| --- | --- | --- |
| [sample-autonomous-cloud-coding-agents](https://github.com/aws-samples/sample-autonomous-cloud-coding-agents) (ABCA). The assignment does not pin this repo, so this is `main` at the time of reading. | `681770d5095e21c805d9678d94a9b2ccdc8b8e03` | 5 Dec 2026, 00:15 IST |
| [sample-agentic-platform](https://github.com/aws-samples/sample-agentic-platform/tree/d94cc2fe58f530e47a1c51e032fa30f269690198), the pinned commit. | `d94cc2fe58f530e47a1c51e032fa30f269690198` | 5 Nov 2026, 01:39 IST |

No cloud account was used and nothing was deployed. Each update ends with what was checked in the files and which picture from the brief does not match those files.

## How this was produced

The notes were written in Cursor against those two checkouts. There is no separate ChatGPT or Claude share link. The "what I verified" section on each update is the record of what was opened, what was kept, and what was rejected.
