"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ArrowRight, ShieldAlert } from "lucide-react";
import { WorkspaceLoading } from "./views/WorkspaceChrome";
import TeamWorkspace from "@/app/TeamWorkspace";
import { browserDb } from "@/lib/supabase";
import { browserAuthHeaders } from "@/lib/browserAuth";
import { monitorWorkspaceHref, readExactReleaseIntent, type ExactReleaseIntent } from "@/lib/releaseReviewIntent";
import { sampleAlerts, sampleDecisions, sampleWatches } from "@/app/workspace/sampleData";
import styles from "./workspace.module.css";

export default function WorkspacePage() {
  return <Suspense fallback={<WorkspaceLoading />}><WorkspaceSession /></Suspense>;
}

function WorkspaceSession() {
  const search = useSearchParams();
  const release = search.get("intent") === "monitor" ? readExactReleaseIntent(search.toString()) : null;
  const workspaceHref = release ? monitorWorkspaceHref(release) : "/workspace";
  const accountHref = `/account?next=${release ? encodeURIComponent(workspaceHref) : workspaceHref}`;
  const db = useMemo(() => browserDb(), []);
  const [state, setState] = useState<"checking" | "ready" | "signed-out" | "error">("checking");

  useEffect(() => {
    document.body.classList.add("guardrails-workspace-mode");
    return () => document.body.classList.remove("guardrails-workspace-mode");
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void browserAuthHeaders(db)
        .then((headers) => setState(headers.Authorization ? "ready" : "signed-out"))
        .catch(() => setState("error"));
    }, 0);
    return () => window.clearTimeout(timer);
  }, [db]);

  if (state === "checking") return <WorkspaceLoading />;
  if (state === "ready") return <TeamWorkspace />;
  if (state === "error") return <main className={styles.statePage}><ShieldAlert/><strong>Workspace unavailable</strong><p>We could not verify your session. Your public security reports are still available.</p><div className={styles.stateActions}><Link href={accountHref}>Sign in again <ArrowRight/></Link><Link href="/registry">Open registry</Link></div></main>;
  return <WorkspaceGate release={release} accountHref={accountHref} />;
}

function displayName(watch: (typeof sampleWatches)[number]) {
  const extensions = watch.extensions;
  const record = Array.isArray(extensions) ? extensions[0] : extensions;
  return record?.display_name || watch.extension_id;
}

function WorkspaceGate({ release, accountHref = "/account?next=/workspace" }: { release?: ExactReleaseIntent | null; accountHref?: string }) {
  const clineWatch = sampleWatches[0];
  const clineDecision = sampleDecisions[0];
  const clineAlert = sampleAlerts[0];
  const eslintWatch = sampleWatches[2];
  return (
    <main className={styles.gate}>
      <section>
        <Link href="/" className="gr:font-mono gr:text-xs gr:text-accent">GuardRails / Workspace</Link>
        <h1>Review updates with your team.</h1>
        <p>See what changed, assign a reviewer and keep a record of who approved each version.</p>
        <div className={styles.stateActions}>
          <Link href={accountHref}>Create your workspace <ArrowRight /></Link>
          <Link href="/registry">Browse public reports</Link>
        </div>
        {release && <p className={styles.pinnedRelease}>Selected version <code>{release.extensionId}@{release.version}</code></p>}
      </section>
      <section className={styles.gatePreview} aria-label="Example workspace preview">
        <header><strong>Review queue</strong><em>Sample data</em></header>
        <dl className={styles.previewMetrics}>
          <div><dt>Need review</dt><dd>{sampleDecisions.length}</dd></div>
          <div><dt>Monitored</dt><dd>{sampleWatches.length}</dd></div>
          <div><dt>Alerts</dt><dd>{sampleAlerts.length}</dd></div>
        </dl>
        <div className={styles.previewItem}>
          <div><strong>{displayName(clineWatch)}</strong><code>{clineWatch.baseline_version} → {clineDecision.version}</code></div>
          <span className="gr:text-review gr:text-sm">Review</span>
          <small>{clineAlert.title}</small>
        </div>
        <div className={styles.previewItem}>
          <div><strong>{displayName(eslintWatch)}</strong><code>{eslintWatch.baseline_version}</code></div>
          <span className="gr:text-pass gr:text-sm">Approved</span>
          <small>No change in permissions</small>
        </div>
      </section>
    </main>
  );
}
