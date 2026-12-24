import { stagingGithubSubjects } from "./stagingGithubIds.mjs";

// Staging reviewers are admitted only by configured numeric GitHub subjects,
// independently of the unchanged single app administrator.
export function allowedStagingUser(owner: unknown, subject: string, reviewers: unknown = "") {
  return stagingGithubSubjects(owner, reviewers)?.includes(subject) === true;
}

export async function stagingSession(request: Request, db: D1Database | undefined, owner: unknown, reviewers: unknown = "") {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)gr_session=(gr_[A-Za-z0-9_-]+)(?:;|$)/)?.[1];
  const subjects = stagingGithubSubjects(owner, reviewers);
  if (!db || !token || !subjects) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const ids = subjects.map(subject => "github:" + subject);
  const row = await db.prepare(
    "SELECT u.id AS user_id,u.provider_subject FROM app_sessions s JOIN app_users u ON u.id=s.user_id " +
    "WHERE s.token_hash=? AND s.expires_at>? AND u.id IN (" + ids.map(() => "?").join(",") + ") AND u.provider='github' LIMIT 1",
  ).bind(hash, new Date().toISOString(), ...ids).first<{user_id:string;provider_subject:string}>();
  // Recheck the current configuration for each request, including already
  // issued sessions. No email, username, or app role can substitute identity.
  return !!row && row.user_id === "github:" + row.provider_subject && subjects.includes(row.provider_subject);
}

export function stagingSignIn(url: URL) {
  const error = url.pathname === "/account" ? url.searchParams.get("error") : null;
  const failed = error !== null;
  const message = error === "denied"
    ? "This GitHub account is not approved for private staging. Ask the project owner for review access."
    : error === "invalid_state" || error === "missing_code"
      ? "Sign-in expired or did not complete. Open the link in your browser and try again."
      : failed ? "Sign-in didn’t complete. Try again with an approved GitHub account."
        : "Sign in with an approved GitHub account to review this build.";
  const next = failed || url.pathname.startsWith("/api/") || url.pathname.startsWith("//")
    ? "/" : url.pathname + url.search;
  const signIn = "/api/auth/github?next=" + encodeURIComponent(next);
  const page = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Private staging · GuardRails</title>
<style>body{margin:0;background:#090a0d;color:#f4f6fa;font:16px system-ui;display:grid;place-items:center;min-height:100svh}
main{max-width:350px;margin:24px;text-align:center}small{color:#a1b8fa;letter-spacing:.12em}h1{font-size:30px;letter-spacing:-.04em}
p{color:#afb7c7;line-height:1.5}a{display:block;background:#eef1ff;color:#0d1119;padding:14px;margin-top:26px;border-radius:8px;text-decoration:none;font-weight:600}</style>
<main><small>GUARDRAILS</small><h1>Private staging</h1>
<p>${message}</p>
<a href="${signIn}">Continue with GitHub</a></main></html>`;
  return new Response(page,{status:failed?403:401,headers:{
    "Content-Type":"text/html; charset=utf-8",
    "Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    "Referrer-Policy":"no-referrer",
  }});
}

// OpenNext can expose an internal origin to route handlers behind a proxy.
// Pin the callback and return URL to the actual staging hostname.
export function githubRequestUrl(request: Request, stagingRevision: string) {
  const url = new URL(request.url);
  if (stagingRevision) {
    url.protocol = "https:";
    url.hostname = "testui.abscissa.dev";
    url.port = "";
  }
  return url;
}
