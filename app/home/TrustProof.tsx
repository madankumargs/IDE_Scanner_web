import Link from "next/link";
import { getPublicMetrics } from "@/lib/publicMetrics";
import styles from "./review.module.css";

export default async function TrustProof() {
  const metrics = await getPublicMetrics();
  const rows = [
    [metrics.exact_releases_analyzed, "Releases analyzed"],
    [metrics.high_risk_reviews, "High-risk reviews"],
    [metrics.block_decisions, "Block decisions"],
    [metrics.known_bad_artifacts, metrics.known_bad_artifacts === 1 ? "Known malicious package" : "Known malicious packages"],
  ] as const;
  return <section className={styles.metrics} aria-label="Registry statistics">
    <dl>{rows.map(([count, label]) => <div key={label}>
      <dt>{label}</dt><dd>{metrics.as_of && count !== null ? count.toLocaleString("en-US") : "—"}</dd>
    </div>)}</dl>
    <div>{metrics.as_of ? <span>Registry snapshot · {metrics.as_of.slice(0, 10)} UTC</span> : <span>Registry data unavailable</span>}
      <Link href="/metrics">How to read these numbers ↗</Link>
    </div>
  </section>;
}
