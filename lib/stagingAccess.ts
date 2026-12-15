// Staging has one GitHub identity. A matching email, username or team role
// cannot replace GitHub's numeric account ID.
export function allowedStagingUser(owner: unknown, subject: string) {
  return /^[1-9][0-9]*$/.test(subject) && owner === "github:" + subject;
}

export async function stagingSession(request: Request, db: D1Database | undefined, owner: unknown) {
  const token = request.headers.get("cookie")?.match(/(?:^|;\s*)gr_session=(gr_[A-Za-z0-9_-]+)(?:;|$)/)?.[1];
  if (!db || !token || typeof owner !== "string" || !/^github:[1-9][0-9]*$/.test(owner)) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  const row = await db.prepare(
    "SELECT u.provider_subject FROM app_sessions s JOIN app_users u ON u.id=s.user_id " +
    "WHERE s.token_hash=? AND s.expires_at>? AND u.id=? AND u.provider='github' LIMIT 1",
  ).bind(hash, new Date().toISOString(), owner).first<{provider_subject:string}>();
  return !!row && allowedStagingUser(owner, row.provider_subject);
}

export function stagingSignIn(url: URL) {
  const failed = url.pathname === "/account" && url.searchParams.has("error");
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
<p>${failed ? "Sign-in didn’t complete. Try again with the approved GitHub account." : "Sign in with the approved GitHub account to review this build."}</p>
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
