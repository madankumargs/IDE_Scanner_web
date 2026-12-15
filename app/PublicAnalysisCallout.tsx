"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import ui from "./extensions/release.module.css";
import { ArrowRight, FileText, ShieldCheck } from "lucide-react";
import DeepScanButton from "@/app/DeepScanButton";
import { browserDb } from "@/lib/supabase";
import { publicAnalysisAction } from "@/lib/publicAnalysisAction";

type Props = {
  extensionId: string;
  version: string;
  scanned: boolean;
  fullAnalysisHref?: string;
  initialSignedIn: boolean;
  scanSupported?: boolean;
  scanSupportReason?: string;
};

type SessionState = "checking" | "signed-in" | "signed-out";

export default function PublicAnalysisCallout({
  extensionId,
  version,
  scanned,
  fullAnalysisHref,
  initialSignedIn,
  scanSupported,
  scanSupportReason,
}: Props) {
  const db = useMemo(() => browserDb(), []);
  const [sessionState, setSessionState] = useState<SessionState>(
    initialSignedIn ? "signed-in" : "checking",
  );

  useEffect(() => {
    let active = true;

    async function checkSession() {
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store" });
        const body = await response.json().catch(() => ({}));
        if (response.ok && body.user) {
          if (active) setSessionState("signed-in");
          return;
        }
      } catch {
        // Supabase remains the compatibility path when the session endpoint is unavailable.
      }

      try {
        const user = (await db?.auth.getUser())?.data.user;
        if (active) setSessionState(user ? "signed-in" : "signed-out");
      } catch {
        if (active) setSessionState("signed-out");
      }
    }

    void checkSession();
    return () => {
      active = false;
    };
  }, [db]);

  const signedIn = sessionState === "signed-in";
  const action = publicAnalysisAction({
    extensionId,
    version,
    fullAnalysisHref,
    scanned,
    signedIn,
  });

  return (
    <div className={ui.tools}>
        {scanned ? (
          sessionState === "checking" ? (
            <button className={ui.primary} type="button" disabled aria-busy="true">
              Checking sign-in…
            </button>
          ) : action.requiresSignIn ? (
            <Link className={ui.primary} href={action.href}>
              {action.label}
              <ArrowRight size={16} />
            </Link>
          ) : (
            <a className={ui.primary} href={action.href}>
              {action.label}
              <ShieldCheck size={16} />
            </a>
          )
        ) : (
          <DeepScanButton
            extensionId={extensionId}
            version={version}
            scanSupported={scanSupported}
            scanSupportReason={scanSupportReason}
          />
        )}
        <Link
          className={ui.secondary}
          href={`/extensions/${encodeURIComponent(extensionId)}`}
        >
          Read README and releases <FileText size={16} />
        </Link>
    </div>
  );
}
