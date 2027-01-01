"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Activity, ArrowRight, BadgeCheck, Blocks, CircleAlert, Clock3, Inbox, KeyRound, LayoutDashboard, Laptop, ListChecks, Plus, Radar, RefreshCw, RotateCcw, Settings, ShieldCheck, X } from "lucide-react";
import ExtensionSearch from "@/app/ExtensionSearch";
import BrandMark from "@/app/BrandMark";
import { addBasketItem, resetAtLabel, type BasketItem } from "@/lib/multiScan/client";
import { clearPendingSelection, pendingSelectionFeedback, readPendingSelection, readStoredBasket, restorePendingSelection, updateStoredBasket } from "@/lib/multiScan/pendingSelection";
import { useMultiScanPrincipal } from "@/lib/multiScan/usePrincipal";
import styles from "./multiScanning.module.css";

type User = { id: string; provider: string };
type BatchItem = BasketItem & { id: string; status: string; analysis_status: string; report_status: string; attempt_count: number; can_retry: boolean; scan_id?: string | null; error_message?: string | null; decision?: string; verdict?: string; report_url?: string };
type Batch = { id: string; status: string; total_items: number; completed_items: number; failed_items: number; incomplete_items: number; created_at: string; items: BatchItem[] };
type Usage = { used: number; limit: number; reset_at: string };
const ACTIVE = new Set(["queued", "reserved", "dispatched", "scanning", "running"]);
const accountHref = "/account?next=%2Fworkspace%2Fmulti-scanning";

function batchStatusClass(status: string) {
  if (status === "completed") return styles.statusCompleted;
  if (status === "failed") return styles.statusFailed;
  if (status === "partial") return styles.statusPartial;
  if (ACTIVE.has(status)) return styles.statusActive;
  return styles.statusPending;
}

const workspaceLinks = [
  ["Overview", "/workspace", LayoutDashboard],
  ["Inventory", "/workspace?view=inventory", Laptop],
  ["Trust ledger", "/workspace?view=trust", KeyRound],
  ["Capabilities", "/workspace?view=capabilities", Radar],
  ["Review inbox", "/workspace?view=inbox", Inbox],
  ["Extensions", "/workspace?view=extensions", Blocks],
  ["Badges", "/workspace?view=badges", BadgeCheck],
  ["Decisions", "/workspace?view=decisions", ShieldCheck],
  ["Activity", "/workspace?view=activity", Activity],
  ["Multi-extension scanning", "/workspace/multi-scanning", ListChecks],
  ["Settings", "/workspace?view=settings", Settings],
] as const;

function WorkspaceShell({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    document.body.classList.add("guardrails-workspace-mode");
    return () => document.body.classList.remove("guardrails-workspace-mode");
  }, []);
  return <div className={styles.workspace} data-testid="multi-scanning-workspace">
    <aside className={styles.sidebar}>
      <Link className={styles.brand} href="/workspace"><BrandMark/><strong>GuardRails</strong></Link>
      <span className={styles.navLabel}>Workspace</span>
      <nav aria-label="Workspace navigation">
        {workspaceLinks.map(([label, href, Icon]) => <Link key={label} href={href}
          className={label === "Multi-extension scanning" ? styles.navActive : undefined}
          aria-current={label === "Multi-extension scanning" ? "page" : undefined}>
          <Icon/><span>{label}</span>
        </Link>)}
      </nav>
      <div className={styles.sidebarFoot}>Security workspace <i/></div>
    </aside>
    <div className={styles.mainColumn}>
      <header className={styles.topbar}><Link href="/workspace">Workspace</Link><Link href="/registry">Browse extensions <ArrowRight/></Link></header>
      {children}
    </div>
  </div>;
}

export default function MultiScanningClient() {
  const session = useMultiScanPrincipal();
  const invalidateSession = session.invalidate;
  const principalId = session.status === "ready" ? session.principal.id : null;
  const principalRef = useRef(principalId);
  const epoch = useRef(0);
  useLayoutEffect(() => { principalRef.current = principalId; epoch.current++; }, [principalId]);
  const captureOwner = useCallback(() => {
    const owner = principalRef.current;
    const generation = epoch.current;
    return { owner, current: () => principalRef.current === owner && epoch.current === generation };
  }, []);
  const [basketOwner, setBasketOwner] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [sessionChecked, setSessionChecked] = useState(false);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [basket, setBasket] = useState<BasketItem[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [selectedBatch, setSelectedBatch] = useState<Batch | null>(null);
  const [manual, setManual] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [basketSaving, setBasketSaving] = useState(false);
  const [gateHref, setGateHref] = useState(accountHref);
  const [gateMessage, setGateMessage] = useState("");
  const pendingSubmit = useRef<{ owner: string; payload: string; key: string } | null>(null);
  const savingCount = useRef(0);

  const loadBatch = useCallback(async (id: string) => {
    const scope = captureOwner();
    const owner = scope.owner;
    if (!owner) throw new Error("Account changed.");
    const response = await fetch(`/api/multi-scans/${encodeURIComponent(id)}`, { cache: "no-store", headers: { "X-Expected-User": owner } });
    const body = await response.json().catch(() => ({}));
    if ((response.status === 401 || body.code === "principal_changed") && scope.current()) invalidateSession();
    if (!response.ok) throw new Error(body.error || "Could not refresh this batch.");
    if (scope.current()) setSelectedBatch(body as Batch);
    return body as Batch;
  }, [invalidateSession, captureOwner]);

  const loadOverview = useCallback(async (knownUsage?: Usage) => {
    const scope = captureOwner();
    const owner = scope.owner;
    if (!owner) return;
    const headers = { "X-Expected-User": owner };
    const [usageResponse, batchesResponse] = await Promise.all([
      knownUsage ? Promise.resolve(null) : fetch("/api/multi-scans/usage", { cache: "no-store", headers }),
      fetch("/api/multi-scans", { cache: "no-store", headers }),
    ]);
    if (!scope.current()) return;
    if ([usageResponse, batchesResponse].some(response => response?.status === 401 || response?.status === 409)) {
      invalidateSession();
      return;
    }
    if (usageResponse && !usageResponse.ok || !batchesResponse.ok) throw new Error("Multi-scanning is unavailable for this account right now.");
    const batchesBody = await batchesResponse.json();
    const nextUsage = knownUsage || await usageResponse!.json() as Usage;
    if (!scope.current()) return;
    setUsage(nextUsage);
    const recent = Array.isArray(batchesBody.batches) ? batchesBody.batches as Batch[] : [];
    setBatches(recent);
    const queryId = new URLSearchParams(window.location.search).get("batch");
    const id = queryId || recent[0]?.id;
    if (id) await loadBatch(id);
    else setSelectedBatch(null);
  }, [loadBatch, invalidateSession, captureOwner]);

  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      setBasketOwner(null);
      setBasket([]);
      setManual("");
      setUsage(null);
      setBusy(false);
      setBasketSaving(false);
      savingCount.current = 0;
      // A foreground recheck temporarily has no principal. Keep the key for
      // the same account so an uncertain submission can be replayed safely.
      if (session.status === "guest" || (principalId && pendingSubmit.current?.owner !== principalId)) {
        pendingSubmit.current = null;
      }
      setBatches([]);
      setSelectedBatch(null);
      setMessage("");
      setError("");
      setGateMessage("");
      setSessionChecked(session.status !== "checking");
      setUser(null);
      const url = new URL(window.location.href);
      setGateHref(`/account?next=${encodeURIComponent(url.pathname + url.search + url.hash)}`);
      if (!principalId || session.status !== "ready") return;
      const current = { id: principalId, provider: "cloudflare" };
      const scope = captureOwner();
      async function initialize() {
        try {
          const pending = readPendingSelection(url.searchParams);
          try {
            if (pending.kind === "selection") {
              const restored = await updateStoredBasket(current.id, rows => {
                if (!live || !scope.current()) throw new Error("Account changed.");
                return restorePendingSelection(rows, pending.item);
              });
              if (!live || !scope.current()) return;
              setBasket(restored.items);
              const feedback = pendingSelectionFeedback(pending.item, restored);
              if (restored.outcome === "full") setError(feedback);
              else setMessage(feedback);
            } else {
              setBasket(readStoredBasket(localStorage, current.id));
              if (pending.kind === "invalid") setError("The requested extension selection is invalid. Choose the release again from the registry.");
            }
            if (pending.kind !== "none") {
              clearPendingSelection(url);
              window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
            }
          } catch {
            if (!live || !scope.current()) return;
            setError("Your saved basket could not be read or updated. Your selection is still in the URL. Refresh to retry.");
          }
          if (!live || !scope.current()) return;
          setUser(current);
          setBasketOwner(current.id);
          void loadOverview().catch(cause => { if (live && scope.current()) setError(cause instanceof Error ? cause.message : "Could not load multi-scanning."); });
        } catch (cause) {
          if (live && scope.current()) setGateMessage(cause instanceof Error ? cause.message : "Could not check your account. Refresh to try again.");
        }
      }
      void initialize();
    });
    return () => { live = false; };
    // The principal ID controls restoration. Usage refreshes do not reset the basket.
  }, [principalId, session.status, loadOverview, captureOwner]);

  useEffect(() => {
    const sync = () => {
      if (!user || principalRef.current !== user.id) return;
      try { setBasket(readStoredBasket(localStorage, user.id)); }
      catch { setError("Your saved basket could not be read. Refresh to try again."); }
    };
    window.addEventListener("storage", sync);
    window.addEventListener("multi-scan-basket", sync);
    return () => { window.removeEventListener("storage", sync); window.removeEventListener("multi-scan-basket", sync); };
  }, [user]);

  const currentBatchId = selectedBatch?.id;
  const currentBatchStatus = selectedBatch?.status;
  useEffect(() => {
    if (!user || !currentBatchId || !ACTIVE.has(currentBatchStatus || "")) return;
    const scope = captureOwner();
    const timer = window.setInterval(() => void loadBatch(currentBatchId).catch(cause => { if (scope.current()) setError(cause instanceof Error ? cause.message : "Could not refresh this batch."); }), 4000);
    return () => window.clearInterval(timer);
  }, [user, currentBatchId, currentBatchStatus, loadBatch, captureOwner]);

  async function changeBasket<T extends { items: BasketItem[] }>(update: (rows: BasketItem[]) => T): Promise<T | null> {
    if (!user) return null;
    const owner = user.id;
    const scope = captureOwner();
    if (principalRef.current !== owner) return null;
    savingCount.current++;
    setBasketSaving(true);
    try {
      const result = await updateStoredBasket(owner, rows => {
        if (!scope.current()) throw new Error("Account changed.");
        return update(rows);
      });
      if (!scope.current()) return null;
      setBasket(result.items);
      window.dispatchEvent(new Event("multi-scan-basket"));
      return result;
    } catch {
      if (scope.current()) setError("Your saved basket could not be read or updated. Refresh to try again.");
      return null;
    } finally {
      if (scope.current()) {
        savingCount.current--;
        setBasketSaving(savingCount.current > 0);
      }
    }
  }

  async function add(item: BasketItem) {
    const scope = captureOwner();
    setError("");
    const result = await changeBasket(rows => addBasketItem(rows, item));
    if (scope.current() && result?.error) setError(result.error);
  }

  async function addManual() {
    const scope = captureOwner();
    const ids = manual.split(/[\s,;]+/).map(value => value.trim()).filter(Boolean);
    if (!ids.length) return;
    if (ids.some(id => id.length > 2048)) {
      setError("An extension identifier is too long.");
      return;
    }
    setError("");
    const result = await changeBasket(rows => {
      let next = rows;
      let error = "";
      for (const extension_id of ids) {
        const update = addBasketItem(next, { extension_id });
        next = update.items;
        if (update.error) { error = update.error; break; }
      }
      return { items: next, error };
    });
    if (!scope.current()) return;
    if (result?.error) setError(result.error);
    if (result) setManual("");
  }

  async function startBatch() {
    if (!basket.length || busy || savingCount.current) return;
    const owner = user?.id;
    const scope = captureOwner();
    if (!owner || principalRef.current !== owner) return;
    setBusy(true); setError(""); setMessage("");
    const payload = JSON.stringify({ items: basket });
    if (pendingSubmit.current?.owner !== owner || pendingSubmit.current.payload !== payload) {
      pendingSubmit.current = { owner, payload, key: crypto.randomUUID() };
    }
    try {
      const response = await fetch("/api/multi-scans", { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": pendingSubmit.current.key, "X-Expected-User": owner }, body: payload });
      const body = await response.json().catch(() => ({}));
      if (!scope.current()) return;
      if (response.status === 401 || body.code === "principal_changed") { session.invalidate(); return; }
      if (!response.ok) throw new Error(body.error || "The batch could not be started.");
      const cleared = await changeBasket(rows => ({ items: JSON.stringify(rows) === JSON.stringify(basket) ? [] : rows }));
      if (!scope.current()) return;
      if (cleared) pendingSubmit.current = null;
      if (!cleared) {
        setBasket([]);
        setError("Batch submitted, but the saved basket could not be cleared. Check your basket before submitting again.");
      }
      setMessage("Batch submitted. You can follow each extension below.");
      await loadOverview();
      if (scope.current() && body.id) await loadBatch(String(body.id));
    } catch (cause) { if (scope.current()) setError(cause instanceof Error ? cause.message : "The batch could not be started."); }
    finally { if (scope.current()) setBusy(false); }
  }

  async function retry(item: BatchItem) {
    if (!selectedBatch || busy) return;
    const scope = captureOwner();
    if (!scope.owner || scope.owner !== user?.id) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/multi-scans/${encodeURIComponent(selectedBatch.id)}/items/${encodeURIComponent(item.id)}/retry`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-Expected-User": scope.owner }, body: JSON.stringify({ attempt_number: item.attempt_count }),
      });
      const body = await response.json().catch(() => ({}));
      if (!scope.current()) return;
      if (response.status === 401 || body.code === "principal_changed") { invalidateSession(); return; }
      if (!response.ok) throw new Error(body.error || "This item could not be retried.");
      await loadBatch(selectedBatch.id);
      if (scope.current()) await loadOverview();
    } catch (cause) { if (scope.current()) setError(cause instanceof Error ? cause.message : "This item could not be retried."); }
    finally { if (scope.current()) setBusy(false); }
  }

  if (!sessionChecked || session.status === "checking" || (principalId && basketOwner !== principalId)) return <WorkspaceShell><main className={styles.page}><p role="status">Checking your account…</p></main></WorkspaceShell>;
  if (session.status === "error") return <WorkspaceShell><main className={styles.page}><p role="alert">Multi-scanning is unavailable. Refresh to try again.</p></main></WorkspaceShell>;
  if (!principalId || !user || user.id !== principalId) return <WorkspaceShell><main className={styles.page}>
    <section className={styles.gate}><ShieldCheck/><span>Multi-extension scanning</span><h1>Scan several extensions together.</h1><p>{gateMessage || "Sign in with a GuardRails account to create a batch, track each exact release, and retry failed items."}</p><Link href={gateMessage ? "/account" : gateHref}>Sign in to continue <ArrowRight/></Link></section>
  </main></WorkspaceShell>;

  return <WorkspaceShell><main className={styles.page}>
    <header className={styles.heading}><div><span>Workspace</span><h1>Multi-extension scanning</h1><p>Choose up to five extensions. Track each version and open its report as soon as it’s ready.</p></div></header>
    <section className={styles.usage} aria-label="Daily batch allowance"><div><Clock3/><span><strong>{usage?.used ?? "—"} of {usage?.limit ?? "—"} batches used today</strong><small>Allowance resets at {usage ? resetAtLabel(usage.reset_at) : "midnight UTC"}</small></span></div><Link href="/registry">Add from registry <ArrowRight/></Link></section>
    {error ? <p className={styles.error} role="alert"><CircleAlert/>{error}</p> : null}
    {message ? <p className={styles.success} role="status"><ShieldCheck/>{message}</p> : null}

    <div className={styles.columns}>
      <section className={styles.panel} aria-labelledby="select-title">
        <header><div><span>New batch</span><h2 id="select-title">Choose extensions</h2></div><b>{basket.length}/5</b></header>
        <p className={styles.note}>Selections specify a version and registry. The scan artifact is resolved when you start the batch.</p>
        <ExtensionSearch compact allowOpenVsxSelection submitLabel="Search registries" placeholder="Extension name, publisher.extension, or registry URL" onSelect={item => add({ extension_id: item.extension_id, version: item.version, registry: item.registry === "openvsx" ? "openvsx" : "vs-marketplace" })}/>
        <label className={styles.manual}>Paste extension IDs<input value={manual} onChange={event => setManual(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); addManual(); } }} placeholder="publisher.extension, one or more"/><small>Separate multiple IDs with spaces, commas, or semicolons.</small></label>
        <button type="button" className={styles.secondary} onClick={addManual}><Plus/> Add IDs</button>
        {basket.length ? <ul className={styles.basket}>{basket.map(item => <li key={item.extension_id.toLowerCase()}><span><strong>{item.extension_id}</strong><small>{item.version ? `Version ${item.version}` : "Latest release will be resolved when submitted"}{item.registry ? ` · ${item.registry === "openvsx" ? "Open VSX" : "VS Marketplace"}` : ""}</small></span><button aria-label={`Remove ${item.extension_id}`} onClick={() => void changeBasket(rows => ({ items: rows.filter(row => row.extension_id.toLowerCase() !== item.extension_id.toLowerCase()) }))}><X/></button></li>)}</ul> : <p className={styles.empty}>Search a registry or paste IDs to fill your batch.</p>}
        <p>Batch selections use the version and registry. The scan artifact is resolved when you start the batch.</p>
        <button type="button" className={styles.primary} onClick={() => void startBatch()} disabled={!basket.length || busy || basketSaving || (usage !== null && usage.used >= usage.limit)}>{busy ? "Submitting…" : "Start batch"}<ArrowRight/></button>
        {usage && usage.used >= usage.limit ? <p className={styles.note}>You have used today’s batch allowance. You can submit again after it resets.</p> : null}
      </section>

      <section className={styles.panel} aria-labelledby="status-title">
        <header><div><span>Progress</span><h2 id="status-title">Batch status</h2></div>{selectedBatch ? <button className={styles.refresh} onClick={() => void loadBatch(selectedBatch.id)}><RefreshCw/> Refresh</button> : null}</header>
        {selectedBatch ? <><div className={styles.batchMeta}><strong className={`${styles.batchStatus} ${batchStatusClass(selectedBatch.status)}`}><i aria-hidden="true"/>{selectedBatch.status.replaceAll("_", " ")}</strong><span><b className={styles.countComplete}>{selectedBatch.completed_items} complete</b> · <b className={styles.countIncomplete}>{selectedBatch.incomplete_items} incomplete</b> · <b className={styles.countFailed}>{selectedBatch.failed_items} failed</b></span></div>
          <ul className={styles.items}>{selectedBatch.items.map(item => <li key={item.id}><div><strong>{item.extension_id}</strong><small>Version {item.version} · {item.status.replaceAll("_", " ")}{item.analysis_status === "incomplete" ? " · Analysis incomplete" : ""}</small>{item.report_status === "ready" && (item.verdict || item.decision) ? <small>Result: {item.verdict || item.decision}</small> : null}{item.error_message ? <small className={styles.itemError}>{item.error_message}</small> : null}</div><div className={styles.itemActions}>{item.report_status === "ready" && item.report_url ? <Link href={item.report_url}>View report <ArrowRight/></Link> : item.status === "completed" ? <span>Report unavailable</span> : null}{item.can_retry ? <button onClick={() => void retry(item)} disabled={busy}><RotateCcw/> Retry</button> : null}</div></li>)}</ul></> : <div className={styles.empty}><p>No batches yet. Choose extensions and start your first batch.</p></div>}
        {batches.length > 1 ? <label className={styles.history}>Recent batches<select value={selectedBatch?.id || ""} onChange={event => void loadBatch(event.target.value)}>{batches.map(batch => <option key={batch.id} value={batch.id}>{new Date(batch.created_at).toLocaleString()} · {batch.status}</option>)}</select></label> : null}
        {selectedBatch && ACTIVE.has(selectedBatch.status) ? <p className={styles.note} role="status">Updating automatically every few seconds while this batch is active.</p> : null}
      </section>
    </div>
  </main></WorkspaceShell>;
}
