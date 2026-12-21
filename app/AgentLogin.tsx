"use client";

import { useEffect, useState } from "react";
import { Bot } from "lucide-react";

// A deployment must opt in at build time and have a configured Worker.
// A missing binding or disabled pilot must not advertise a broken flow.
export function AgentLogin({ className }: { className?: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_AGENT_LOGIN !== "1") return;
    const controller = new AbortController();
    void fetch("/auth/agent/status", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((value) => {
        if (!controller.signal.aborted) setReady(value?.enabled === true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!ready) return null;
  return (
    <a title="Beta identities are temporary. Public research only." className={className} href="/auth/agent/start">
      <Bot size={18} aria-hidden="true" />
      Continue with Agent <small aria-hidden="true">Beta</small>
    </a>
  );
}
