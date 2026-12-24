type Input = {
  extensionId: string;
  version: string;
  fullAnalysisHref?: string;
  scanned: boolean;
  signedIn: boolean;
};

export function publicAnalysisAction({ extensionId, version, fullAnalysisHref, scanned }: Input) {
  const versionHref = `/extensions/${encodeURIComponent(extensionId)}/versions/${encodeURIComponent(version)}`;
  const accountHref = `/account?next=${encodeURIComponent(fullAnalysisHref || versionHref)}`;

  if (scanned && fullAnalysisHref) {
    return { href: fullAnalysisHref, label: "Open Full Analysis", requiresSignIn: false };
  }

  return scanned
    ? { href: accountHref, label: "Sign in for Full Analysis", requiresSignIn: true }
    : { href: accountHref, label: "Sign in to request a Deep Scan", requiresSignIn: true };
}
