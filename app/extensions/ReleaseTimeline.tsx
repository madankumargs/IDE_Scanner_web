import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import ui from "./releaseTimeline.module.css";

type Release = { version?: unknown; decision?: unknown; published_at?: unknown; is_latest?: unknown };
const labels = new Map([
  ["allow", "Analyzed"],
  ["review", "Needs review"],
  ["block", "Flagged by policy"],
  ["incomplete", "Analysis pending"],
]);

export default function ReleaseTimeline({
  extensionId,
  releases,
}: {
  extensionId: string;
  releases: Release[];
}) {
  const versions = releases.filter((item) => item.version);
  function row(item: Release) {
    const version = String(item.version);
    const decision = String(item.decision || "");
    const date = new Date(String(item.published_at || ""));
    return (
      <li key={version}>
        <Link
          href={`/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`}
          aria-label={`Open version ${version}`}
        >
          <strong>
            {version}
            {item.is_latest ? <small>Latest</small> : null}
          </strong>
          {Number.isFinite(date.getTime()) ? (
            <time dateTime={date.toISOString()}>
              {date.toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "medium" })}
            </time>
          ) : (
            <span>Publish date unavailable</span>
          )}
          <span data-decision={decision}>{labels.get(decision) || "Not analyzed"}</span>
          <ArrowUpRight size={16} aria-hidden />
        </Link>
      </li>
    );
  }
  if (!versions.length) return null;
  return (
    <section className={ui.timeline} id="versions" aria-labelledby="release-timeline-heading">
      <header>
        <h2 id="release-timeline-heading">Release history</h2>
        <span>
          {versions.length} {versions.length === 1 ? "version" : "versions"}
        </span>
      </header>
      <p>Each scan covers one version. Check the result again before updating.</p>
      <ul>{versions.slice(0, 5).map(row)}</ul>
      {versions.length > 5 && (
        <details>
          <summary>Earlier versions ({versions.length - 5})</summary>
          <ul>{versions.slice(5).map(row)}</ul>
        </details>
      )}
    </section>
  );
}
