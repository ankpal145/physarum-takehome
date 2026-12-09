import Link from "next/link";

export default function NotFound() {
  return (
    <main className="cover">
      <section className="cover-hero">
        <p className="kicker">Missing page</p>
        <h1>That note is not in this set.</h1>
        <p className="lede">
          The three updates are Understand, Design, and Judge.
        </p>
        <p>
          <Link href="/" className="text-link">
            Back to the cover
          </Link>
        </p>
      </section>
    </main>
  );
}
