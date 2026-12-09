import Link from "next/link";
import { updates } from "@/lib/updates";

const findings = [
  {
    id: "U1",
    text: "Admission is a QUEUED row plus a one-minute EventBridge pickup. Create-task async-invokes the orchestrator. It does not send an SQS message.",
  },
  {
    id: "U1",
    text: "The default guest is AgentCore. The pull request is opened inside the guest with gh pr create. The orchestration table is the sub-issue graph, and it is wired despite a stale comment.",
  },
  {
    id: "U2",
    text: "A merge to main does not build or deploy the agent service. The image tag is latest. Migrations run from a bastion script, not from the chart.",
  },
  {
    id: "I1",
    text: "The isolation gap is the shared compute role and the GitHub token in the guest. Another microVM would bill a second machine for a boundary the session role is supposed to provide.",
  },
  {
    id: "B3",
    text: "Dependencies already exist for ticket sub-issues. The release lock is a conditional flip to releasing before create-task. A red build does not count as finished.",
  },
  {
    id: "J3",
    text: "An empty admission queue is the normal state. A reconciler can log RECONCILER_TOTAL_FAILURE and still return success, so a green Lambda error count does not mean the sweep worked.",
  },
];

export default function Home() {
  return (
    <main className="cover">
      <section className="cover-hero">
        <p className="kicker">Platform engineering and backend</p>
        <h1>Notes from the two sample systems, checked against the files.</h1>
        <p className="lede">
          A reviewer can read the three updates here. The source of each page
          is the markdown in <code>updates/</code>. ABCA was read at{" "}
          <code>681770d</code>. The agentic platform was read at the pinned
          commit <code>d94cc2f</code>.
        </p>
      </section>

      <ol className="update-cards">
        {updates.map((update, index) => (
          <li key={update.id}>
            <Link href={update.href}>
              <span className="card-index">0{index + 1}</span>
              <span className="card-kicker">{update.questions}</span>
              <span className="card-title">{update.title}</span>
              <span className="card-summary">{update.summary}</span>
            </Link>
          </li>
        ))}
      </ol>

      <section className="findings">
        <h2>What changed after reading the code</h2>
        <ul>
          {findings.map((finding) => (
            <li key={finding.text}>
              <span>{finding.id}</span>
              <p>{finding.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="pins">
        <div>
          <h2>Chosen questions</h2>
          <p>
            Infrastructure: I1, stronger isolation. Backend: B3, tasks with
            dependencies. Judgment: J3, a green dashboard.
          </p>
        </div>
        <div>
          <h2>Pins</h2>
          <p>
            ABCA <code>681770d5095e21c805d9678d94a9b2ccdc8b8e03</code>, 5 Dec
            2026, 00:15 IST. Agentic platform{" "}
            <code>d94cc2fe58f530e47a1c51e032fa30f269690198</code>, 5 Nov 2026,
            01:39 IST.
          </p>
        </div>
      </section>
    </main>
  );
}
