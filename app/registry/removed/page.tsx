import type { Metadata } from "next";
import Link from "next/link";
import { listMarketplaceRemovals, removalReasons, removalSnapshotThrough, removalSource } from "@/lib/marketplaceRemovals";
import styles from "./removed.module.css";

export const metadata: Metadata = {
  title: "VS Marketplace removal history",
  description: "Browse extension IDs, dates and reasons recorded by Microsoft when VS Marketplace removed a listing.",
  alternates: { canonical: "/registry/removed" },
};

type Filters = { q?: string | string[]; reason?: string | string[]; page?: string | string[] };

export default async function RemovedMarketplaceExtensions({ searchParams }: { searchParams: Promise<Filters> }) {
  const params = await searchParams;
  const q = typeof params.q === "string" ? params.q.trim().slice(0, 260) : "";
  const reason = typeof params.reason === "string" && removalReasons.includes(params.reason) ? params.reason : "";
  const pageNumber = typeof params.page === "string" ? Number(params.page) : 1;
  const view = listMarketplaceRemovals(q, reason, pageNumber);
  const href = (nextPage: number) => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (reason) next.set("reason", reason);
    next.set("page", String(nextPage));
    return `/registry/removed?${next}`;
  };

  return <main className={styles.page}>
    <Link href="/registry">Back to Registry</Link>
    <h1>VS Marketplace removal history</h1>
    <p>Which extension listings Microsoft removed, when, and why. These are Microsoft’s reasons, not GuardRails scan verdicts. The log does not identify affected versions.</p>
    <p><a href={removalSource}>Microsoft’s removal log</a>{removalSnapshotThrough ? <> · Snapshot includes entries through <time dateTime={removalSnapshotThrough}>{removalSnapshotThrough}</time>.</> : null}</p>
    <form className={styles.filters} action="/registry/removed">
      <label>Extension ID <input name="q" defaultValue={q} placeholder="publisher.extension" maxLength={260}/></label>
      <label>Microsoft’s reason <select name="reason" defaultValue={reason}>
        <option value="">All reasons</option>
        {removalReasons.map((value) => <option key={value} value={value}>{value.charAt(0).toUpperCase() + value.slice(1)}</option>)}
      </select></label>
      <button type="submit">Filter removals</button>
    </form>
    <p>{view.total.toLocaleString("en-US")} matching {view.total === 1 ? "removal" : "removals"}</p>
    {view.entries.length ? <ul className={styles.list} aria-label="Marketplace removals">
      {view.entries.map((item) => <li key={JSON.stringify([item.id, item.date, item.reason])} className={styles.entry}>
        <code>{item.id}</code><time dateTime={item.date}>{item.date}</time><span>{item.reason}</span>
      </li>)}
    </ul> : <p>No entries in this snapshot match those filters.</p>}
    {view.pages > 1 ? <nav className={styles.pagination} aria-label="Removal history pages">
      {view.page > 1 ? <Link href={href(view.page - 1)}>Previous</Link> : null}
      <span>Page {view.page} of {view.pages}</span>
      {view.page < view.pages ? <Link href={href(view.page + 1)}>Next</Link> : null}
    </nav> : null}
  </main>;
}
