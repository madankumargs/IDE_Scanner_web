import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, CircleAlert, Copy, Info, TriangleAlert } from "lucide-react";
import type { EvidenceGroupData } from "./AlertsSection";
import styles from "./overviewPolish.module.css";

type Props = {
  group: EvidenceGroupData;
  index: number;
  inspect: boolean;
  onInspect?: (index: number) => void;
};

export default function OverviewFinding({ group, index, inspect, onInspect }: Props) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(inspect);
  const Icon = group.severity === "MEDIUM" ? TriangleAlert :
    ["HIGH", "CRITICAL"].includes(group.severity) ? CircleAlert : Info;

  useEffect(() => {
    if (!inspect || !trigger.current) return;
    trigger.current.focus({ preventScroll: true });
    trigger.current.scrollIntoView({
      block: "center",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [inspect]);

  return <div className={styles.row} data-severity={group.severity} data-pulse={inspect}>
    <button ref={trigger} type="button" data-finding={index} className={styles.trigger}
      aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const rows = event.currentTarget.closest("section")?.querySelectorAll<HTMLButtonElement>("[data-finding]");
        if (!rows?.length) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        rows[(index + step + rows.length) % rows.length].focus();
      }}>
      <span className={styles.meta}>
        <span className={styles.pill}><Icon size={13} aria-hidden="true" />{group.severity}</span>
        {group.actionability} · {group.occurrences} occurrence{group.occurrences === 1 ? "" : "s"} · {group.locations.length} recorded location{group.locations.length === 1 ? "" : "s"}
      </span>
      <strong>{group.summary}</strong>
      <code>{group.locations.slice(0, 2).join(" · ") || "View evidence"}</code>
      <ChevronDown className={styles.chevron} aria-hidden="true" size={17} />
    </button>
    <div id={id} hidden={!expanded} className={styles.details}>
      {expanded && <>
        <p>Rule <code>{group.rule}</code> · {group.evidenceClasses.join(", ")} evidence</p>
        {group.snippet && group.snippet !== group.summary && <pre>{group.snippet}</pre>}
        {group.locations.length ? group.locations.slice(0, 2).map(path => <Location key={path} path={path} />) :
          <p>No file location was recorded.</p>}
        <a href={`#evidence-${index}`} onClick={event => {
          if (!onInspect || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onInspect(index);
        }}>View full finding</a>
      </>}
    </div>
  </div>;
}

function Location({ path }: { path: string }) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timeout = window.setTimeout(() => setStatus(""), 2000);
    return () => window.clearTimeout(timeout);
  }, [status]);
  return <div className={styles.location}>
    <code>{path}</code>
    <button type="button" aria-label={`Copy path ${path}`} onClick={async () => {
      try {
        await navigator.clipboard.writeText(path);
        setStatus("Copied");
      } catch {
        setStatus("Select the path to copy manually");
      }
    }}><Copy size={14} aria-hidden="true" /><span aria-live="polite">{status || "Copy path"}</span></button>
  </div>;
}
