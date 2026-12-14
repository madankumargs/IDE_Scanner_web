"use client";

import Link from "next/link";
import {
  ArrowRight,
  FileArchive,
  FolderOpen,
  Import,
  LockKeyhole,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { deleteImportedReport, listImportedReports } from "@/lib/reportBundle";
import styles from "./reports.module.css";

const bundleFiles = [
  ["metadata.json", "Scan identity and analyzer versions"],
  ["summary.json", "Decisions and review priorities"],
  ["leaderboard.json", "Compact extension results"],
  ["extensions/*.json", "Findings for each extension"],
  ["rules.json", "Rules used for the analysis"],
  ["posture.json", "Separate editor configuration posture"],
] as const;

export default function ReportsPage() {
  const [reports, setReports] = useState<
    ReturnType<typeof listImportedReports>
  >([]);
  const [ready, setReady] = useState(false);
  const [pendingDelete, setPendingDelete] = useState("");

  useEffect(() => {
    queueMicrotask(() => {
      setReports(listImportedReports());
      setReady(true);
    });
  }, []);

  const summary = useMemo(
    () => ({
      reports: reports.length,
      extensions: reports.reduce(
        (total, report) => total + report.leaderboard.extensions.length,
        0,
      ),
      review: reports.reduce(
        (total, report) =>
          total +
          report.leaderboard.extensions.filter(
            (item) => item.decision === "review",
          ).length,
        0,
      ),
    }),
    [reports],
  );

  function remove(id: string) {
    deleteImportedReport(id);
    setReports(listImportedReports());
    setPendingDelete("");
  }

  return (
    <main className={styles.page} data-reports>
      <header className="gr:flex gr:flex-wrap gr:items-center gr:justify-between gr:gap-6">
        <div>
          <span className="gr:inline-flex gr:gap-2 gr:items-center gr:text-accent gr:text-sm">
            <LockKeyhole size={15}/> Stored in this browser
          </span>
          <h1 className="gr:text-4xl gr:md:text-5xl gr:font-medium gr:tracking-tight gr:my-4">Your saved reports</h1>
          <p>Your files stay in your browser until you remove them.</p>
        </div>
        {ready && reports.length > 0 ? (
          <Link className={styles.action} href="/scan" aria-label="Import report">
            <Import /> Import a report
          </Link>
        ) : null}
      </header>

      {ready && reports.length > 0 ? (
        <section className={styles.metrics} aria-label="Saved report summary">
          <article><strong>{summary.reports}</strong><span>Reports</span></article>
          <article><strong>{summary.extensions}</strong><span>Extensions</span></article>
          <article><strong>{summary.review}</strong><span>Need review</span></article>
        </section>
      ) : null}
      <section className="gr:mt-10" aria-label="Report library">
        {reports.length > 0 ? <h2 className="gr:text-xl gr:font-medium gr:mb-5">Continue where you left off.</h2> : null}
        {!ready ? (
          <div className={styles.loading} role="status">
            <span>Opening your local report library…</span>
          </div>
        ) : reports.length ? (
          <div className={styles.rows}>
            {reports.map((report) => {
              const totals = report.summary.summary;
              const primary = report.leaderboard.extensions[0];
              return (
                <article key={report.id}>
                  <span className={styles.icon}>
                    <ShieldCheck />
                  </span>
                  <div className={styles.identity}>
                    <small>{primary?.extension_id || "Imported report"}</small>
                    <strong>
                      {primary?.name || primary?.extension_id || report.name}
                    </strong>
                    <code>
                      {primary
                        ? `Version ${primary.version}`
                        : "Version unavailable"}
                    </code>
                  </div>
                  <div className={styles.outcome}>
                    <span>Decision</span>
                    <b data-decision={primary?.decision || "incomplete"}>
                      {primary?.decision || "Incomplete"}
                    </b>
                  </div>
                  <div className={styles.signal}>
                    <span>Highest signal</span>
                    <strong>
                      {Math.max(
                        totals.max_risk_score,
                        totals.max_malware_score,
                      )}
                    </strong>
                  </div>
                  <Link
                    className={styles.open}
                    href={`/reports/${encodeURIComponent(report.id)}`}
                  >
                    Open report <ArrowRight />
                  </Link>
                  <button
                    className={styles.delete}
                    onClick={() => setPendingDelete(report.id)}
                    aria-label={`Remove ${report.name}`}
                  >
                    <Trash2 />
                  </button>
                  {pendingDelete === report.id ? (
                    <div
                      className={styles.confirm}
                      role="alertdialog"
                      aria-modal="true"
                      aria-label="Remove imported report"
                    >
                      <div>
                        <strong>Remove this local report?</strong>
                        <p>
                          This only clears the imported bundle from this
                          browser. It does not affect a public Deep Scan.
                        </p>
                      </div>
                      <button onClick={() => setPendingDelete("")}>
                        <X /> Keep report
                      </button>
                      <button onClick={() => remove(report.id)}>
                        <Trash2 /> Remove
                      </button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        ) : (
          <div className={styles.empty}>
            <span>
              <FolderOpen />
            </span>
            <h2>No reports saved on this device.</h2>
            <p>
              Import a report from the CLI or choose an extension to check.
            </p>
            <div>
              <Link className={styles.action} href="/scan">
                Import or analyze <ArrowRight />
              </Link>
              <Link href="/registry">Browse public reports</Link>
            </div>
          </div>
        )}
      </section>

      <details className={styles.contract}>
        <summary>
          <span>
            <FileArchive /> What’s in a report?
          </span>
          <strong>
            View files <ArrowRight />
          </strong>
        </summary>
        <div>
          <header>
            <h2>Files in a GuardRails report</h2>
            <p>
              Importing a report keeps the original scan results and decision.
            </p>
          </header>
          <div className={styles.files}>
            {bundleFiles.map(([name, detail]) => (
              <article key={name}>
                <FileArchive />
                <div>
                  <code>{name}</code>
                  <p>{detail}</p>
                </div>
              </article>
            ))}
          </div>
        </div>
      </details>
    </main>
  );
}
