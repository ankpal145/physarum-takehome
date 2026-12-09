const shared = [
  ["Cognito", "One pool, separate app clients"],
  ["Cost records", "One CUR, separate budget counters"],
  ["Secrets Manager", "One store, separate KMS keys"],
  ["Traces", "One backend, a collector per system"],
];

export function ArchitectureFigure() {
  return (
    <figure className="arch">
      <figcaption>One production environment for both systems</figcaption>
      <div className="arch-shared">
        {shared.map(([name, detail]) => (
          <div key={name}>
            <strong>{name}</strong>
            <span>{detail}</span>
          </div>
        ))}
      </div>
      <div className="arch-planes">
        <section>
          <p className="arch-label">Chat platform, its own VPC</p>
          <ol>
            <li>Terraform: Aurora, Redis, EKS, bastion</li>
            <li>Helm: agent service, LiteLLM, memory gateway</li>
            <li>Model calls through LiteLLM to Bedrock</li>
          </ol>
        </section>
        <section>
          <p className="arch-label">Coding fleet, its own VPC</p>
          <ol>
            <li>Task API on Lambda</li>
            <li>Task, concurrency, and budget tables</li>
            <li>AgentCore by default. ECS or a MicroVM when the repo needs it</li>
            <li>Model calls stay on Bedrock directly</li>
          </ol>
        </section>
      </div>
      <p className="arch-note">
        The two VPCs share identity, the secrets store, cost tags, and the
        trace backend. They do not share a network path to Aurora, and a
        coding guest does not hold the chat model key.
      </p>
    </figure>
  );
}
