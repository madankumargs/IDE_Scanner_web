"use client";

import { ArrowUpRight, X } from "lucide-react";
import { useState } from "react";
import styles from "./agentPilotNotice.module.css";

export default function AgentPilotNotice() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <aside className={styles.strip} aria-label="Agent sign-in pilot" data-nosnippet>
      <a
        href="https://agent-pilot.abscissa.dev/"
        target="_blank"
        rel="noopener noreferrer nofollow"
        aria-label="Private beta: Try Continue with Agent on the Abscissa pilot (opens in a new tab)"
      >
        <span className={styles.badge}>Private beta</span>
        <span className={styles.message}>Try Continue with Agent<span className={styles.detail}> on the Abscissa pilot</span></span>
        <ArrowUpRight size={15} aria-hidden="true" />
      </a>
      <button type="button" aria-label="Dismiss agent pilot announcement" onClick={() => setDismissed(true)}>
        <X size={15} aria-hidden="true" />
      </button>
    </aside>
  );
}
