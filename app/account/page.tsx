"use client";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, LockKeyhole, Mail } from "lucide-react";
import { browserDb } from "@/lib/supabase";
import { normalizeEmail } from "@/lib/emailOtp";
import { trackProductEvent } from "@/lib/analyticsEvents";
import { safeNext } from "@/lib/safeNext";
import { AgentLogin } from "@/app/AgentLogin";
import EntryShell from "./EntryShell";
import styles from "./EntryShell.module.css";
import { accountDestination, isAdminPath } from "./destination";

type Account = { email: string; canAdmin: boolean; legacy: boolean };
const adminMessages = {
  denied: "This account has no admin role. Use an authorized account or ask the owner for access.",
  expired: "Your sign-in expired. Start again to get a fresh link.",
  unavailable: "Admin sign-in is temporarily unavailable. Try again in a moment.",
};
const errors: Record<string, string> = {
  agent_unavailable: "Agent sign-in could not be completed. Start again or use a personal account.",
  invalid_link: "This email link has expired. Request another one.",
  invalid_state: "Your sign-in expired. Try again.",
  missing_email: "Your provider did not return a verified email. Try another method.",
  provider_unavailable: "This provider is temporarily unavailable. Try another method.",
};

export default function AccountPage() {
  const db = useMemo(() => browserDb(), []);
  const [agentAvailable, setAgentAvailable] = useState(false);
  const [account, setAccount] = useState<Account | null>();
  const [email, setEmail] = useState("");
  const [emailForm, showEmailForm] = useState(false);
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const params = new URLSearchParams(typeof window === "undefined" ? "" : location.search);
  const nextCandidate = accountDestination(params.get("next"));
  const next = nextCandidate ? safeNext(nextCandidate) : "";
  const status = params.get("admin");
  const notice = status === "denied" || status === "expired" || status === "unavailable" ? adminMessages[status] : "";
  const admin = isAdminPath(next) || Boolean(notice);
  const resume = params.get("continue") === "1";
  const hackathon = params.get("source") === "hackathon";
  const providerError = params.get("error");
  const adminHome = typeof window !== "undefined" && location.hostname === "abscissa.dev"
    ? "https://admin.abscissa.dev/" : "/admin";
  const returnTo = next || "/account?continue=1";
  const problem = message || (providerError ? errors[providerError] || "Could not sign in. Choose a sign-in method to try again." : "");

  useEffect(() => {
    let active = true;
    async function load() {
      let agent = false;
      let current: Account | null = null;
      try {
        const res = await fetch("/api/auth/session?account=1", { cache: "no-store" });
        if (!res.ok) throw new Error();
        const body = await res.json();
        // The Worker reports availability on the same private session lookup.
        agent = process.env.NEXT_PUBLIC_AGENT_LOGIN === "1" && res.headers.get("X-Abscissa-Agent") === "1";
        if (body.user) {
          current = { email: body.user.email || "", canAdmin: body.canAdmin === true, legacy: body.user.provider === "supabase" };
        } else if (db) {
          const user = (await db.auth.getSession()).data.session?.user;
          if (user) current = { email: user.email || "", canAdmin: false, legacy: true };
        }
      } catch {
        if (active) setMessage("Could not check your account. Refresh to try again.");
      }
      if (!active) return;
      // An admin return is always checked by the server. Never create a team here.
      if (current && !notice && !providerError && (next || resume)) {
        window.location.replace(next || (current.canAdmin ? adminHome : "/workspace"));
        return;
      }
      setAgentAvailable(agent && !current);
      setAccount(current);
    }
    void load();
    return () => { active = false; };
  }, [db, next, resume, notice, providerError, adminHome]);

  function trackSignIn() {
    if (admin) return;
    trackProductEvent({
      name: "workspace_signup_started",
      source_route: "/account",
      entry_point: next.startsWith("/monitor") ? "monitor" : next.startsWith("/extensions/") ? "report" : "account",
    });
  }
  function oauth(provider: "google" | "github") {
    trackSignIn();
    const route = provider === "google" ? "/api/auth/google" : "/api/auth/github";
    window.location.assign(route + "?next=" + encodeURIComponent(returnTo));
  }
  async function sendEmailLink() {
    const address = normalizeEmail(email);
    if (!address) return setMessage("Enter an email address.");
    trackSignIn();
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/auth/email/request?next=" + encodeURIComponent(returnTo), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: address }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        return setMessage(body.error || "Unable to send a link. Please try again.");
      }
      setEmail(address);
      setSent(true);
    } catch {
      setMessage("Email sign-in is unavailable. Try Google or GitHub.");
    } finally { setPending(false); }
  }
  async function signOut() {
    setPending(true);
    try {
      if (account?.legacy) await db?.auth.signOut();
      if (!(await fetch("/api/auth/logout", { method: "POST" })).ok) throw new Error();
      window.location.replace(admin ? adminHome : "/account");
    } catch {
      setPending(false);
      setMessage("Could not sign out. Try again.");
    }
  }

  if (account === undefined) return <EntryShell><p role="status">Checking sign-in…</p></EntryShell>;
  if (notice || account) {
    const target = notice || account?.canAdmin ? adminHome : "/workspace";
    return (
      <EntryShell>
        {admin && <LockKeyhole className={styles.indicator} />}
        <h1>{notice ? status === "denied" ? "Access required" : "Admin sign-in" : "Your account"}</h1>
        <p>{notice || account?.email}</p>
        <div className={styles.actions}>
          {status !== "denied" && <a className={styles.action + " " + styles.primary} href={target}>
            {notice ? "Restart sign-in" : account?.canAdmin ? "Open admin" : "Open workspace"} <ArrowRight />
          </a>}
          {account && <button className={status === "denied" ? styles.action : styles.quiet} disabled={pending} onClick={() => void signOut()}>
            {notice ? "Switch account" : "Sign out"}
          </button>}
          {!account && status === "denied" && <a className={styles.action} href={adminHome}>Sign in again</a>}
        </div>
        {problem && <p className={styles.error} role="alert">{problem}</p>}
      </EntryShell>
    );
  }
  if (sent) return <EntryShell>
    <Mail className={styles.indicator} />
    <h1>Check your inbox</h1><p>Open the sign-in link sent to {email} in this browser.</p>
    <button className={styles.quiet} onClick={() => setSent(false)}>Use a different email</button>
  </EntryShell>;
  const subtitle = admin ? "Use the account with your admin role."
    : next.startsWith("/extensions/") ? "Return to your report after sign-in."
    : hackathon ? "Continue to your Hackathon Builder Pass."
    : "Continue to your workspace.";
  return (
    <EntryShell>
      {admin && <LockKeyhole className={styles.indicator} />}
      <h1>{admin ? "Admin sign-in" : "Sign in to GuardRails"}</h1>
      <p>{subtitle}</p>
      <div className={styles.actions}>
        <button className={styles.action + " " + styles.primary} onClick={() => oauth("github")}><GitHubMark />Continue with GitHub</button>
        <button className={styles.action} onClick={() => oauth("google")}><GoogleMark />Continue with Google</button>
        {agentAvailable && !admin && !hackathon && <AgentLogin className={styles.action} />}
        {!admin && (emailForm ? (
          <form onSubmit={(event) => { event.preventDefault(); void sendEmailLink(); }}>
            <input autoFocus className={styles.field} type="email" placeholder="you@company.com" aria-label="Email address"
              autoComplete="email" value={email} onChange={event => setEmail(event.target.value)} disabled={pending} required />
            <button className={styles.action} disabled={pending}>{pending ? "Sending…" : "Email me a secure link"}</button>
          </form>
        ) : <button className={styles.quiet} onClick={() => showEmailForm(true)}><Mail />Continue with email</button>)}
      </div>
      {problem && <p className={styles.error} role="alert">{problem}</p>}
    </EntryShell>
  );
}
function GoogleMark() {
  return (
    <svg className="googleMark" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M21.35 12.23c0-.71-.06-1.4-.18-2.05H12v3.88h5.24a4.48 4.48 0 0 1-1.94 2.94v2.51h3.23c1.89-1.74 2.82-4.3 2.82-7.28Z"
      />
      <path
        fill="#34A853"
        d="M12 21.75c2.63 0 4.84-.87 6.45-2.36L15.22 16.9c-.87.58-1.98.92-3.22.92-2.55 0-4.71-1.72-5.48-4.03H3.18v2.59A9.75 9.75 0 0 0 12 21.75Z"
      />
      <path
        fill="#FBBC05"
        d="M6.52 13.79A5.87 5.87 0 0 1 6.21 12c0-.62.11-1.23.31-1.79V7.62H3.18A9.75 9.75 0 0 0 2.25 12c0 1.57.38 3.05.93 4.38l3.34-2.59Z"
      />
      <path
        fill="#EA4335"
        d="M12 6.18c1.43 0 2.71.49 3.72 1.45l2.79-2.79C16.83 3.27 14.63 2.25 12 2.25a9.75 9.75 0 0 0-8.82 5.37l3.34 2.59C7.29 7.9 9.45 6.18 12 6.18Z"
      />
    </svg>
  );
}
function GitHubMark() {
  return (
    <svg className="githubMark" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M12 .5C5.73.5.5 5.73.5 12c0 5.02 3.44 9.27 8.21 10.78.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.74.08-.74 1.21.08 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.49 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.46-1.33-5.46-5.92 0-1.31.47-2.38 1.23-3.22-.12-.3-.53-1.52.12-3.17 0 0 1.01-.32 3.3 1.23A11.5 11.5 0 0 1 12 6.76c1.02 0 2.05.14 3.01.41 2.29-1.55 3.3-1.23 3.3-1.23.65 1.65.24 2.87.12 3.17.77.84 1.23 1.91 1.23 3.22 0 4.6-2.8 5.61-5.47 5.91.43.37.81 1.09.81 2.2v3.27c0 .32.22.69.83.57A11.5 11.5 0 0 0 23.5 12C23.5 5.73 18.27.5 12 .5Z"
      />
    </svg>
  );
}
