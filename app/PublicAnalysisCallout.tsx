"use client";

import Link from "next/link";
import ui from "./extensions/release.module.css";
import { ArrowRight, FileText, ShieldCheck } from "lucide-react";
import DeepScanButton from "@/app/DeepScanButton";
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

export default function PublicAnalysisCallout({
  extensionId,
  version,
  scanned,
  fullAnalysisHref,
  initialSignedIn,
  scanSupported,
  scanSupportReason,
}: Props) {
  const action = publicAnalysisAction({
    extensionId,
    version,
    fullAnalysisHref,
    scanned,
    signedIn: initialSignedIn,
  });

  return (
    <div className={ui.tools}>
        {scanned ? (
          action.requiresSignIn ? (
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
