"use client";

import Link from "next/link";
import { useState } from "react";
import {
  Bot,
  Check,
  ChevronRight,
  Clipboard,
  FileCode2,
  GitFork,
  KeyRound,
  Network,
  Share2,
  TerminalSquare,
  Waypoints,
} from "lucide-react";
import type { PermissionCategoryId, PermissionPassportModel } from "@/lib/permissionPassport";
import styles from "./permissionPassport.module.css";

const icons = {
  files: FileCode2,
  terminal: TerminalSquare,
  network: Network,
  secrets: KeyRound,
  editor: Waypoints,
  agents: Bot,
} satisfies Record<PermissionCategoryId, typeof FileCode2>;

export default function PermissionPassport({
  passport,
  reportHref,
  compact = false,
}: {
  passport: PermissionPassportModel;
  reportHref?: string;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const freshness = freshnessCopy(passport);
  const observed = passport.categories.filter((category) => category.state === "observed").length;
  function download() {
    const blob = new Blob([JSON.stringify(passport, null, 2)], {
      type: "application/json",
    });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${passport.extension_id}-${passport.analyzed_version}-permission-passport.json`;
    anchor.click();
    URL.revokeObjectURL(href);
  }
  async function copyLink() {
    try {
      if (!navigator.clipboard) return;
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return (
    <section
      className={`${styles.passport} ${compact ? styles.compact : ""}`}
      aria-labelledby={`permission-passport-${passport.analyzed_version}`}
    >
      <header>
        <div>
          <span>Version {passport.analyzed_version}</span>
          <h2 id={`permission-passport-${passport.analyzed_version}`}>What can this extension access?</h2>
          <p>
            {passport.categories.every((c) => c.state === "unknown")
              ? "No completed analysis for this release."
              : "An extension may use other types of access that the scan missed."}
          </p>
        </div>
        <div className={`${styles.freshness} ${styles[passport.freshness]}`}>
          <strong>{freshness.title}</strong>
          <small>{freshness.detail}</small>
        </div>
      </header>
      <div className={styles.summary}>
        <span>
          {passport.categories.every((c) => c.state === "unknown")
            ? "Access unknown"
            : observed + " of " + passport.categories.length + " categories observed"}
        </span>
        <div aria-hidden="true">
          {passport.categories.map((c) => (
            <i key={c.id} data-state={c.state} />
          ))}
        </div>
      </div>
      <div className={styles.categories}>
        {passport.categories.map((category) => {
          const Icon = icons[category.id];
          return (
            <article key={category.id} data-state={category.state}>
              <Icon />
              <div>
                <strong>{category.label}</strong>
                <span>{category.summary}</span>
                {category.signals.length > 0 && <p>{category.signals.join(" · ")}</p>}
              </div>
              <em>
                {category.state === "observed" ? <Check /> : null}
                {category.state === "observed"
                  ? "Observed"
                  : category.state === "unknown"
                    ? "Unknown"
                    : "Not observed"}
              </em>
            </article>
          );
        })}
      </div>
      {passport.relationship_summary.declared ? (
        <aside
          className={`${styles.relationships} ${passport.relationship_summary.requires_separate_review ? styles.relationshipReview : ""}`}
          aria-label="Declared extension relationships"
        >
          <GitFork />
          <div>
            <strong>Declared extension relationships</strong>
            <p>
              {passport.relationship_summary.scanned} of {passport.relationship_summary.declared} related
              release{passport.relationship_summary.declared === 1 ? "" : "s"} have scan results.
            </p>
          </div>
          <em>
            {passport.relationship_summary.requires_separate_review
              ? "Separate review required"
              : "Evidence complete"}
          </em>
        </aside>
      ) : null}
      <footer>
        <span>Access can change with each update.</span>
        <div>
          <button type="button" onClick={() => void copyLink()}>
            {copied ? <Check /> : <Share2 />} {copied ? "Copied" : "Copy link"}
          </button>
          <button type="button" onClick={download}>
            <Clipboard /> Export JSON
          </button>
          {reportHref ? (
            <Link href={reportHref}>
              View report <ChevronRight />
            </Link>
          ) : null}
        </div>
      </footer>
    </section>
  );
}

function freshnessCopy(passport: PermissionPassportModel) {
  if (passport.freshness === "current")
    return {
      title: "Latest version",
      detail: `Version ${passport.latest_version}`,
    };
  if (passport.freshness === "newer_release")
    return {
      title: "Newer release available",
      detail: `Latest version ${passport.latest_version}`,
    };
  if (passport.freshness === "pending")
    return {
      title: "Analysis incomplete",
      detail: "Do not treat this as approval",
    };
  return { title: "Not analyzed", detail: "No scan results available" };
}
