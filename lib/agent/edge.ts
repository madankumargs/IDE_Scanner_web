import type { PrivateDatabase } from "../cloudflarePrivate";
import * as oidc from "openid-client";
import { getResearch } from "../research";

const transactionCookie = "__Host-gr_agent_login";
// Pending sign-in only. Session duration and one-time callback checks are unchanged.
const transactionSeconds = 600;
const sessionCookie = "__Host-gr_agent";
const lifetime = 1800;
const prefix = "/auth/agent/";
const headers = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

type Settings = {
  origin: string;
  issuer: string;
  client: string;
  key: string;
  db: PrivateDatabase;
  tenant: string;
  draining: boolean;
  readOnly: boolean;
};

function httpsOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      value === url.origin &&
      !/(^|\.)(vercel\.app|workers\.dev|github\.dev)$/.test(url.hostname)
    );
  } catch {
    return false;
  }
}

// The beta issuer is disposable. Bind each exception to its own website
// registration. Changing the issuer creates a separate identity namespace.
function approvedBeta(origin: string, issuer: unknown, client: unknown, enabled: unknown) {
  return enabled === "1" && issuer === "https://agent-issuer.vercel.app" && (
    (origin === "https://agent-pilot.abscissa.dev" && client === "e12fc6cf-5f61-4741-912a-44ae19f6b9a7") ||
    (origin === "https://abscissa.dev" && client === "d955e8ed-b19c-4071-bdeb-48c02ca2eb5a")
  );
}

export function configuration(
  env: Record<string, unknown>,
  requestOrigin: string,
): Settings | null {
  const {
    AGENT_SITE_ORIGIN: origin,
    AGENT_ISSUER: issuer,
    AGENT_CLIENT_ID: client,
    AGENT_PKCS8: key,
    ABSCISSA_AGENT_DATA: db,
  } = env;
  if (
    !["open", "draining"].includes(String(env.AGENT_TRAFFIC ?? "open")) ||
    !["save", "view"].includes(String(env.AGENT_ACCESS ?? "save")) ||
    (env.AGENT_GENERATION !== undefined &&
      (typeof env.AGENT_GENERATION !== "string" || !/^[1-9][0-9]{0,11}$/.test(env.AGENT_GENERATION))) ||
    env.AGENT_ENABLED !== "1" ||
    !httpsOrigin(origin) ||
    requestOrigin !== origin ||
    typeof issuer !== "string" ||
    (!httpsOrigin(issuer) && !approvedBeta(origin, issuer, client, env.AGENT_DISPOSABLE_PILOT)) ||
    issuer === origin ||
    !db ||
    typeof client !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(client) ||
    typeof key !== "string" ||
    !key.trim()
  )
    return null;
  return {
    origin,
    issuer,
    client,
    key,
    db: db as PrivateDatabase,
    // Preserve existing sessions until the operator explicitly changes generation.
    tenant: JSON.stringify(env.AGENT_GENERATION === undefined
      ? [origin, issuer, client] : [origin, issuer, client, env.AGENT_GENERATION]),
    draining: env.AGENT_TRAFFIC === "draining",
    readOnly: env.AGENT_ACCESS === "view",
  };
}

function cookie(name: string, value: string, ttl: number) {
  return (
    name +
    "=" +
    value +
    "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" +
    ttl
  );
}

function redirect(location: string, ...cookies: string[]) {
  const h = new Headers(headers);
  h.set("Location", location);
  for (const value of cookies) h.append("Set-Cookie", value);
  return new Response(null, { status: 303, headers: h });
}

function issue(status: number) {
  return new Response("Agent access unavailable", { status, headers });
}

function makeToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "hex",
  );
}
async function digest(value: string) {
  return Buffer.from(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  ).toString("hex");
}
function readCookie(source: string, key: string) {
  const values = source
    .split(";")
    .map((v) => v.trim())
    .filter((v) => v.startsWith(key + "="));
  if (values.length !== 1) return null;
  const token = values[0]!.slice(key.length + 1);
  return /^[0-9a-f]{64}$/.test(token) ? token : null;
}

// Same server profile as Continue with Agent's Node SDK. The Worker imports
// the site's signing key from a secret binding instead of a filesystem.
async function clientFor({ issuer, client, key }: Settings) {
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.from(key, "base64"),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const config = await oidc.discovery(
    new URL(issuer),
    client,
    {
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
    },
    oidc.PrivateKeyJwt(privateKey),
    { timeout: 10 },
  );
  const meta = config.serverMetadata();
  for (const endpoint of [
    meta.authorization_endpoint,
    meta.token_endpoint,
    meta.jwks_uri,
  ]) {
    if (!endpoint || new URL(endpoint).origin !== issuer)
      throw new Error("Invalid provider metadata");
  }
  oidc.enableNonRepudiationChecks(config);
  return config;
}

type Transaction = { verifier: string; state: string; nonce: string };
async function begin(settings: Settings, now: number) {
  const { db, tenant, origin } = settings;
  const client = await clientFor(settings);
  const verifier = oidc.randomPKCECodeVerifier();
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const binding = makeToken();
  const url = oidc.buildAuthorizationUrl(client, {
    redirect_uri: origin + prefix + "callback",
    response_type: "code",
    scope: "openid",
    prompt: "login",
    nonce,
    state,
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: "S256",
  });
  await db.batch([
    db.prepare("DELETE FROM agent_redirects WHERE expires <= ?").bind(now),
    db.prepare("DELETE FROM agent_sessions WHERE expires <= ?").bind(now),
    db
      .prepare(
        "INSERT INTO agent_redirects(binding,tenant,verifier,state,nonce,expires) VALUES(?,?,?,?,?,?)",
      )
      .bind(
        await digest(binding),
        tenant,
        verifier,
        state,
        nonce,
        now + transactionSeconds * 1000,
      ),
  ]);
  return redirect(url.href, cookie(transactionCookie, binding, transactionSeconds));
}

async function finish(
  settings: Settings,
  url: URL,
  source: string,
  now: number,
) {
  const { db, tenant, origin, issuer, client } = settings;
  const binding = readCookie(source, transactionCookie);
  if (!binding) throw new Error("Missing sign-in");
  // Atomically consume the browser binding before any token request.
  const tx = await db
    .prepare(
      "DELETE FROM agent_redirects WHERE binding=? AND tenant=? AND expires>? RETURNING verifier,state,nonce",
    )
    .bind(await digest(binding), tenant, now)
    .first<Transaction>();
  if (!tx) throw new Error("Expired sign-in");
  const config = await clientFor(settings);
  const tokens = await oidc.authorizationCodeGrant(config, url, {
    pkceCodeVerifier: tx.verifier,
    expectedNonce: tx.nonce,
    expectedState: tx.state,
    idTokenExpected: true,
  });
  const claims = tokens.claims();
  if (
    !claims ||
    claims.iss !== issuer ||
    claims.aud !== client ||
    claims.actor_type !== "agent" ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    claims.sub.length > 255
  )
    throw new Error("Invalid identity");
  const session = makeToken();
  const previous = readCookie(source, sessionCookie);
  const identity = [origin, issuer, claims.sub];
  // Membership is limited to the identity's own list of public material.
  // No mapping to gr_session, Supabase users, a team, or the admin role.
  await db.batch([
    db
      .prepare(
        "INSERT INTO agent_accounts(id,origin,issuer,subject) VALUES(?,?,?,?) ON CONFLICT(origin,issuer,subject) DO NOTHING",
      )
      .bind(crypto.randomUUID(), ...identity),
    db
      .prepare("DELETE FROM agent_sessions WHERE digest=? AND tenant=?")
      .bind(previous ? await digest(previous) : "", tenant),
    db
      .prepare(
        "INSERT INTO agent_sessions(digest,tenant,expires,account) SELECT ?,?,?,id FROM agent_accounts WHERE origin=? AND issuer=? AND subject=?",
      )
      .bind(await digest(session), tenant, now + lifetime * 1000, ...identity),
  ]);
  return redirect(
    origin + "/workspace",
    cookie(transactionCookie, "", 0),
    cookie(sessionCookie, session, lifetime),
  );
}

function hasHumanSession(cookies: string) {
  return /(?:^|;\s*)(?:gr_session=|sb-[^=;]+=)/.test(cookies);
}

// Keep the provider list atomic without a second round trip. This hint only
// affects display. The start route independently enforces the same checks.
export function accountProviders(request: Request, env: Record<string, unknown>, response: Response) {
  const url = new URL(request.url);
  if (env.AGENT_TRAFFIC === "draining" || request.method !== "GET" || url.pathname !== "/api/auth/session" ||
      url.searchParams.get("account") !== "1" || !response.ok ||
      hasHumanSession(request.headers.get("cookie") ?? "") || !configuration(env, url.origin)) return response;
  const result = new Response(response.body, response);
  result.headers.set("X-Abscissa-Agent", "1");
  result.headers.set("Cache-Control", "private, no-store");
  return result;
}

export async function agentRoute(
  request: Request,
  env: Record<string, unknown>,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith(prefix)) return null;
  const cookies = request.headers.get("cookie") ?? "";
  const session = readCookie(cookies, sessionCookie);
  const human = hasHumanSession(cookies);
  const settings = configuration(env, url.origin);
  if (!settings || human) return issue(404);
  const { origin, db, tenant } = settings;
  const action = path.slice(prefix.length);
  const post = request.method === "POST";
  const now = Date.now();
  try {
    if (request.method !== "GET" && !post) return issue(405);
    if (settings.draining && !post && (action === "status" || action === "start"))
      return issue(503);
    if (!post && action === "status")
      return Response.json({ enabled: true }, { headers });
    if (!post && action === "start") {
      if (request.headers.get("sec-fetch-site") !== "same-origin")
        return issue(403);
      return await begin(settings, now);
    }
    if (!post && action === "callback")
      return await finish(settings, url, cookies, now);
    if (
      post &&
      (request.headers.get("origin") !== origin ||
        request.headers.get("sec-fetch-site") !== "same-origin")
    )
      return issue(403);
    if (!session) return issue(401);
    const hash = await digest(session);
    if (post && action === "logout") {
      await db
        .prepare("DELETE FROM agent_sessions WHERE digest=? AND tenant=?")
        .bind(hash, tenant)
        .run();
      return redirect(origin + "/", cookie(sessionCookie, "", 0));
    }
    const user = await db
      .prepare(
        "SELECT account,expires FROM agent_sessions WHERE digest=? AND tenant=? AND expires>?",
      )
      .bind(hash, tenant, now)
      .first<{ account: string; expires: number }>();
    if (!user && !post && action === "workspace")
      return issue(401);
    if (!user)
      return redirect(
        origin + "/account?error=agent_unavailable",
        cookie(sessionCookie, "", 0),
      );
    if (!post && action === "workspace") {
      const { results } = await db
        .prepare("SELECT report FROM agent_reading_list WHERE account=?")
        .bind(user.account)
        .all<{ report: string }>();
      return Response.json(
        { expires: user.expires, readOnly: settings.readOnly, saved: results.map(({ report }) => report).filter(slug => getResearch(slug)) },
        { headers },
      );
    }
    const match = /^(save|remove)\/([a-z0-9-]+)$/.exec(action);
    if (!post || !match || !getResearch(match[2]))
      return issue(404);
    if (settings.readOnly) return issue(403);
    const sql =
      match[1] === "save"
        ? "INSERT OR IGNORE INTO agent_reading_list(account,report) SELECT account,? FROM agent_sessions WHERE digest=? AND tenant=? AND expires>?"
        : "DELETE FROM agent_reading_list WHERE report=? AND account IN (SELECT account FROM agent_sessions WHERE digest=? AND tenant=? AND expires>?)";
    await db.prepare(sql).bind(match[2], hash, tenant, Date.now()).run();
    return redirect(origin + "/workspace");
  } catch {
    if ((action === "start" || action === "callback"))
      return redirect(
        origin + "/account?error=agent_unavailable",
        cookie(transactionCookie, "", 0),
      );
    return issue(503);
  }
}
