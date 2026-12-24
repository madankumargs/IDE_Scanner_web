"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { sendFirstPartyEvent } from "@/lib/firstPartyAnalytics";
import ui from "./extensions/release.module.css";
import { Check, Copy, Download, TriangleAlert } from "lucide-react";
import TeamDecisionAction from "@/app/TeamDecisionAction";
import MonitorExtensionAction from "@/app/MonitorExtensionAction";

function useFeedback() {
  const [status, setStatus] = useState<"idle" | "pending" | "success" | "error">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function start() {
    window.clearTimeout(timer.current);
    setStatus("pending");
  }
  function finish(result: "success" | "error") {
    setStatus(result);
    timer.current = window.setTimeout(() => setStatus("idle"), 2000);
  }
  return { status, start, finish };
}

function ReportUtilities({ exportUrl, utilityMode }: { exportUrl: string; utilityMode: boolean }) {
  const copy = useFeedback();
  const download = useFeedback();
  const buttonClass = utilityMode ? undefined : "button buttonQuiet";

  async function copyLink() {
    if (copy.status === "pending") return;
    copy.start();
    try {
      await navigator.clipboard.writeText(window.location.href);
      copy.finish("success");
      sendFirstPartyEvent("share_copied", window.location.pathname);
    } catch {
      copy.finish("error");
    }
  }

  async function exportReport(event: MouseEvent<HTMLAnchorElement>) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (download.status === "pending") return;
    download.start();
    try {
      const response = await fetch(exportUrl, { cache: "no-store", redirect: "error" });
      const disposition = response.headers.get("content-disposition") ?? "";
      if (!response.ok || !/^attachment;/i.test(disposition)) throw new Error("Export unavailable");
      const link = document.createElement("a");
      link.download = disposition.match(/filename="([^"]+)"/i)?.[1] ?? "guardrails-evidence.json";
      link.href = URL.createObjectURL(await response.blob());
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
      link.click();
      download.finish("success");
    } catch {
      download.finish("error");
    }
  }

  const ExportIcon = download.status === "success" ? Check : download.status === "error" ? TriangleAlert : Download;
  const CopyIcon = copy.status === "success" ? Check : copy.status === "error" ? TriangleAlert : Copy;
  const exportLabel = { idle: "Export report", pending: "Exporting…", success: "Exported", error: "Export failed" }[download.status];
  const copyLabel = { idle: "Copy link", pending: "Copying…", success: "Copied", error: "Copy failed" }[copy.status];
  return <>
    <a className={buttonClass} href={exportUrl} onClick={exportReport} aria-live="polite">
      <ExportIcon size={15} aria-hidden="true" /> {exportLabel}
    </a>
    <button className={buttonClass} type="button" onClick={() => void copyLink()} aria-live="polite">
      <CopyIcon size={15} aria-hidden="true" /> {copyLabel}
    </button>
  </>;
}

export default function ReportActions({ extensionId, version, scanId, mode = "all" }: {
  extensionId: string;
  version: string;
  scanId: string;
  mode?: "all" | "utilities" | "workflow";
}) {
  const exportUrl = `/api/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}/export?scanId=${encodeURIComponent(scanId)}`;
  return <div className={mode === "utilities" ? ui.utility : "reportActions"} aria-label="Report actions">
    {mode !== "utilities" ? <MonitorExtensionAction key={`monitor:${scanId}`} extensionId={extensionId} version={version} scanId={scanId} /> : null}
    {mode !== "workflow" ? <ReportUtilities key={exportUrl} exportUrl={exportUrl} utilityMode={mode === "utilities"} /> : null}
    {mode !== "utilities" ? <TeamDecisionAction key={`decision:${scanId}`} scanId={scanId} extensionId={extensionId} version={version} /> : null}
  </div>;
}
