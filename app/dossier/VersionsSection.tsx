import Link from "next/link";
import styles from "./reportShell.module.css";
import DossierSectionHead from "@/app/dossier/DossierSectionHead";
import type { ReportVersion } from "@/lib/reportContract";

export default function VersionsSection({
  id,
  versions,
  current,
}: {
  id: string;
  versions: ReportVersion[];
  current: string;
}) {
  return (
    <>
      <DossierSectionHead
        eyebrow="Release history"
        title="Published versions"
        detail="Select another release to see its report."
      />
      {versions.length ? (
        <ul className={styles.history}>
          {versions.map((item) => {
            const decision = versionDecision(item.decision);
            const isCurrent = item.version === current;
            return (
              <li key={item.version}>
                {isCurrent ? (
                  <strong aria-current="true">{item.version} · Viewing</strong>
                ) : (
                  <Link
                    prefetch={false}
                    href={`/extensions/${encodeURIComponent(id)}/versions/${encodeURIComponent(item.version)}`}
                  >
                    {item.version} ↗
                  </Link>
                )}
                <span
                  className={`decisionTechnical ${decision.toLowerCase().replaceAll(" ", "-")}`}
                >
                  {decision}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p>No other releases were listed.</p>
      )}
    </>
  );
}

function versionDecision(value: unknown) {
  const decision = String(value || "").toLowerCase();
  return decision === "allow"
    ? "ALLOW"
    : decision === "review"
      ? "REVIEW"
      : decision === "block"
        ? "BLOCK"
        : decision === "incomplete"
          ? "INCOMPLETE"
          : "NOT ANALYZED";
}
