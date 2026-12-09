# Prompts

Cursor, one chat. These are the prompts for the three updates, in the order I used them.

## 1

Read the take-home against ABCA `681770d5095e21c805d9678d94a9b2ccdc8b8e03` and the agentic platform `d94cc2fe58f530e47a1c51e032fa30f269690198`. Every answer needs a concrete example. Keep it short, and cite the file that proves it. Code is optional.

## 2

Trace one task, "add a health-check endpoint", from `bgagent submit` to the pull request. Cover the budget check, the guardrail, the queue, the guest, and who opens the pull request.

## 3

Trace a one-line change to `agentic-chat` from git to `POST /api/agentic-chat/invoke`. Include the workflow, the Helm command, where migrations run, and how `LITELLM_KEY` reaches the pod.

## 4

Design one production environment for both systems. Say what is shared, what stays separate, and the two things to watch first.

## 5

For the same week, ship a Helm change and a CDK change through a pull request, then staging, then production. Say what is missing today and what the rollback does to the schema.

## 6

Isolate the guest that runs "add a health-check endpoint". Start from the session role, the GitHub token, and the attachment prefix. Say what happens at ten times the tasks.

## 7

Make task B, "add an API endpoint that uses the new column", wait until task A, "add the column", has finished, and branch B from A's branch. This has to work for a CLI task. Use the orchestration table that already exists.

## 8

Judge this proposal: on every merge to main, build the image, apply Helm to production, and run migrations in a pod start hook. Say what is right, what to reject, and three checks before trusting a revised design.

## 9

Judge this report: all healthy, pods Running, queue empty, while coding tasks have been sitting for an hour and the queue is empty because intake is broken. Say what to look up first, and which alarms are worth having.

## 10

Check the answers against `admission-queue-pickup.ts`, `agent.ts`, `ecr-push.yml`, `deploy-application.sh`, `orchestration-release.ts`, and `reconcile-stranded-tasks.ts`. At the end of each update, list the files that were opened and the claim each one supports.
