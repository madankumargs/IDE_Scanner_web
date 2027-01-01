"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type Principal = { id: string; usage: { used: number; limit: number; reset_at: string } };
type State = { status: "checking" | "error" } | { status: "guest"; legacy?: boolean } | { status: "ready"; principal: Principal };

export function useMultiScanPrincipal() {
  const [state, setState] = useState<State>({ status: "checking" });
  const generation = useRef(0);
  const invalidate = useCallback(() => {
    generation.current++;
    setState({ status: "checking" });
    window.dispatchEvent(new Event("multi-scan-session-changed"));
  }, []);
  useEffect(() => {
    let active = true;
    let controller: AbortController | null = null;
    let refreshTimer: number | undefined;
    async function check(foreground = true) {
      controller?.abort();
      controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      const ticket = ++generation.current;
      if (foreground) setState({ status: "checking" });
      try {
        const response = await fetch("/api/multi-scans/usage", { cache: "no-store", signal });
        const body = response.ok ? await response.json() : null;
        if (!active || ticket !== generation.current) return;
        if (response.status === 401) {
          // This probe only explains the sign-in gate. Eligibility always comes from usage.
          const account = await fetch("/api/auth/session?account=1", { cache: "no-store", signal })
            .then(res => res.ok ? res.json() : null).catch(() => null);
          if (active && ticket === generation.current) setState({ status: "guest", legacy: account?.user?.provider === "supabase" });
        }
        else if (!response.ok || typeof body?.user_id !== "string" || !body.user_id ||
          !Number.isFinite(body.used) || !Number.isFinite(body.limit) || typeof body.reset_at !== "string") setState({ status: "error" });
        else setState({ status: "ready", principal: { id: body.user_id, usage: { used: body.used, limit: body.limit, reset_at: body.reset_at } } });
      } catch {
        if (active && ticket === generation.current) setState({ status: "error" });
      }
    }
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void check(), 250);
    };
    const forceRefresh = () => { if (document.visibilityState !== "hidden") void check(); };
    const visibility = () => { if (document.visibilityState === "hidden") invalidate(); else refresh(); };
    forceRefresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("multi-scan-session-changed", forceRefresh);
    document.addEventListener("visibilitychange", visibility);
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") void check(false); }, 60000);
    return () => {
      active = false; generation.current++;
      controller?.abort(); window.clearTimeout(refreshTimer);
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh); window.removeEventListener("pageshow", refresh);
      window.removeEventListener("storage", refresh); window.removeEventListener("multi-scan-session-changed", forceRefresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [invalidate]);
  return { ...state, invalidate };
}
