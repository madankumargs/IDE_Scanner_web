import "server-only";

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { WorkspaceConflictError } from "@/lib/workspaceConflict";
import { recordOperationalEvent } from "@/lib/admin/telemetry";

type PrivateRow = Record<string, unknown>;
type PrivateResult<T extends PrivateRow = PrivateRow> = {
  results: T[];
  success?: boolean;
  meta?: Record<string, unknown>;
};

export type PrivateDatabase = {
  prepare(query: string): {
    bind(...values: unknown[]): {
      all<T extends PrivateRow = PrivateRow>(): Promise<PrivateResult<T>>;
      first<T extends PrivateRow = PrivateRow>(): Promise<T | null>;
      run(): Promise<PrivateResult>;
    };
    all<T extends PrivateRow = PrivateRow>(): Promise<PrivateResult<T>>;
    first<T extends PrivateRow = PrivateRow>(): Promise<T | null>;
    run(): Promise<PrivateResult>;
  };
  batch<T = PrivateResult>(statements: unknown[]): Promise<T[]>;
};

export type AppUser = {
  id: string;
  email: string;
  display_name: string;
  provider: string;
  provider_subject: string;
};

export type AppProfile = {
  user_id: string;
  role: string | null;
  primary_ide: string | null;
  use_case: string | null;
  onboarding_completed: boolean;
};

export type AppAuthUser = AppUser & {
  user_metadata: { full_name?: string; user_name?: string };
  app_metadata: { provider: string };
};

export function privateDb(): PrivateDatabase {
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    const freshMode = (typeof env.ABSCISSA_FRESH_SCAN_GENERATION === "string" && env.ABSCISSA_FRESH_SCAN_GENERATION.trim()
      ? env.ABSCISSA_FRESH_SCAN_GENERATION : process.env.ABSCISSA_FRESH_SCAN_GENERATION) === "1";
    if (freshMode) {
      // Never route fresh-mode writes into the historic registry fallback.
      // Require all three explicitly distinct binding handles before serving
      // the fresh generation; operators must additionally verify database IDs.
      const primary = env.ABSCISSA_SCAN_DATA as PrivateDatabase | undefined;
      const previous = env.ABSCISSA_PREVIOUS_SCAN_DATA;
      const legacy = env.ABSCISSA_LEGACY_SCAN_DATA;
      if (primary && previous && legacy && primary !== previous && primary !== legacy && previous !== legacy) return primary;
      throw new Error("Fresh Cloudflare scan generation bindings are incomplete or ambiguous.");
    }
    const db = (env.ABSCISSA_SCAN_DATA || env.ABSCISSA_REGISTRY) as PrivateDatabase | undefined;
    if (db) return db;
  } catch {
    // Local tests and the Node dev server do not have a Cloudflare context.
  }
  throw new Error("Cloudflare D1 private storage is not available.");
}

export function legacyScanDb(): PrivateDatabase | null {
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    return (env.ABSCISSA_LEGACY_SCAN_DATA as PrivateDatabase | undefined) ?? null;
  } catch {
    return null;
  }
}

// Explicit historical binding for the former writable generation. This is
// read-only by contract; it is never used by privateDb() or any writer.
export function previousScanDb(): PrivateDatabase | null {
  try {
    const env = getCloudflareContext().env as unknown as Record<string, unknown>;
    return (env.ABSCISSA_PREVIOUS_SCAN_DATA as PrivateDatabase | undefined) ?? null;
  } catch {
    return null;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return randomUUID();
}

export function newSessionToken(): string {
  return `gr_${randomBytes(32).toString("base64url")}`;
}

export function tokenFromRequest(request: Request): string {
  const bearer = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "").trim();
  if (bearer?.startsWith("gr_")) return bearer;
  const cookies = parseCookies(request.headers.get("cookie") || "");
  return String(cookies.gr_session || "");
}

export function parseCookies(header: string): Record<string, string> {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value)
      .map(([key, ...value]) => [key, decodeURIComponent(value.join("="))]),
  );
}

export function sessionHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function userFromSession(request: Request): Promise<AppAuthUser | null> {
  const token = tokenFromRequest(request);
  if (!token) return null;
  const row = await privateDb()
    .prepare(
      `SELECT u.id,u.email,u.display_name,u.provider,u.provider_subject
       FROM app_sessions s JOIN app_users u ON u.id=s.user_id
       WHERE s.token_hash=? AND s.expires_at>? LIMIT 1`,
    )
    .bind(sessionHash(token), nowIso())
    .first<AppUser>();
  return row ? toAuthUser(row) : null;
}

export function toAuthUser(user: AppUser): AppAuthUser {
  return {
    ...user,
    user_metadata: { full_name: user.display_name, user_name: user.display_name },
    app_metadata: { provider: user.provider },
  };
}

export async function profileForUser(userId: string): Promise<AppProfile | null> {
  const row = await privateDb()
    .prepare("SELECT user_id,role,primary_ide,use_case,onboarding_completed FROM app_profiles WHERE user_id=?")
    .bind(userId)
    .first<PrivateRow>();
  return row
    ? {
        user_id: String(row.user_id),
        role: row.role ? String(row.role) : null,
        primary_ide: row.primary_ide ? String(row.primary_ide) : null,
        use_case: row.use_case ? String(row.use_case) : null,
        onboarding_completed: Number(row.onboarding_completed || 0) === 1,
      }
    : null;
}

export async function upsertGithubUser(input: {
  subject: string;
  email: string;
  displayName: string;
}): Promise<AppAuthUser> {
  return upsertExternalUser({ ...input, provider: "github", idPrefix: "github" });
}

// Staging reviewers must never inherit another app account via the generic
// provider/email merge path. Insert/update only the same GitHub ID/subject;
// an email/subject collision on another account is a database constraint
// error and cannot issue a session for that account.
export async function upsertStagingGithubUser(input: {
  subject: string;
  email: string;
  displayName: string;
}): Promise<AppAuthUser> {
  if (!/^[1-9][0-9]{0,19}$/.test(input.subject) || !Number.isSafeInteger(Number(input.subject))) throw new Error("Invalid staging GitHub identity.");
  const db = privateDb();
  const id = "github:" + input.subject;
  const now = nowIso();
  await db.prepare(
    `INSERT INTO app_users(id,email,display_name,provider,provider_subject,created_at,updated_at)
     VALUES(?,?,?,'github',?,?,?)
     ON CONFLICT(id) DO UPDATE SET email=excluded.email,display_name=excluded.display_name,updated_at=excluded.updated_at
     WHERE app_users.provider='github' AND app_users.provider_subject=excluded.provider_subject`,
  ).bind(id,input.email,input.displayName,input.subject,now,now).run();
  const user = await db.prepare(
    "SELECT id,email,display_name,provider,provider_subject FROM app_users WHERE id=? AND provider='github' AND provider_subject=? LIMIT 1",
  ).bind(id,input.subject).first<AppUser>();
  if (!user || user.id !== id || user.provider !== "github" || user.provider_subject !== input.subject) {
    throw new Error("Staging GitHub identity conflict.");
  }
  return toAuthUser(user);
}

export async function upsertGoogleUser(input: {
  subject: string;
  email: string;
  displayName: string;
}): Promise<AppAuthUser> {
  return upsertExternalUser({ ...input, provider: "google", idPrefix: "google" });
}

export async function upsertEmailUser(email: string): Promise<AppAuthUser> {
  const db = privateDb();
  const existing = await db
    .prepare("SELECT id,email,display_name,provider,provider_subject FROM app_users WHERE email=? OR provider_subject=? LIMIT 1")
    .bind(email, `email:${email}`)
    .first<AppUser>();
  const user = existing || {
    id: `email:${email}`,
    email,
    display_name: email.split("@")[0].slice(0, 120),
    provider: "email",
    provider_subject: `email:${email}`,
  } satisfies AppUser;
  const now = nowIso();
  await db
    .prepare(
      `INSERT INTO app_users(id,email,display_name,provider,provider_subject,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(email) DO UPDATE SET updated_at=excluded.updated_at`,
    )
    .bind(user.id, email, user.display_name, user.provider, user.provider_subject, now, now)
    .run();
  return toAuthUser({ ...user, email });
}

async function upsertExternalUser(input: {
  subject: string;
  email: string;
  displayName: string;
  provider: "github" | "google";
  idPrefix: string;
}): Promise<AppAuthUser> {
  const db = privateDb();
  const existing = await db
    .prepare("SELECT id,email,display_name,provider,provider_subject FROM app_users WHERE provider_subject=? OR email=? LIMIT 1")
    .bind(input.subject, input.email)
    .first<AppUser>();
  const now = nowIso();
  if (existing) {
    await db
      .prepare("UPDATE app_users SET email=?,display_name=?,updated_at=? WHERE id=?")
      .bind(input.email, input.displayName, now, existing.id)
      .run();
    return toAuthUser({ ...existing, email: input.email, display_name: input.displayName });
  }
  const user = existing || {
    id: `${input.idPrefix}:${input.subject}`,
    email: input.email,
    display_name: input.displayName,
    provider: input.provider,
    provider_subject: input.subject,
  } satisfies AppUser;
  await db
    .prepare(
      `INSERT INTO app_users(id,email,display_name,provider,provider_subject,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?)
       ON CONFLICT(provider_subject) DO UPDATE SET email=excluded.email,display_name=excluded.display_name,updated_at=excluded.updated_at`,
    )
    .bind(user.id, input.email, input.displayName, user.provider, user.provider_subject, now, now)
    .run();
  return toAuthUser({ ...user, email: input.email, display_name: input.displayName });
}

export async function createSession(userId: string): Promise<string> {
  const token = newSessionToken();
  const now = nowIso();
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await privateDb()
    .prepare("INSERT INTO app_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)")
    .bind(sessionHash(token), userId, expires, now)
    .run();
  await recordOperationalEvent({ name: "login", user_id: userId });
  return token;
}

export async function deleteSession(request: Request): Promise<void> {
  const token = tokenFromRequest(request);
  if (!token) return;
  await privateDb().prepare("DELETE FROM app_sessions WHERE token_hash=?").bind(sessionHash(token)).run();
}

export function sessionCookie(
  token: string,
  maxAge = 30 * 24 * 60 * 60,
  secure = true,
): string {
  return `gr_session=${encodeURIComponent(token)}; Max-Age=${maxAge}; Path=/; HttpOnly;${secure ? " Secure;" : ""} SameSite=Lax`;
}

export function clearSessionCookie(): string {
  return sessionCookie("", 0);
}

export function requestIsSecure(request: Request): boolean {
  const forwarded = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  return new URL(request.url).protocol === "https:" || forwarded === "https";
}

export { safeNext } from "./safeNext";

export async function workspaceState(teamId: string): Promise<Record<string, unknown>> {
  return (await workspaceStateWithSnapshot(teamId)).state;
}

export async function workspaceStateWithSnapshot(teamId: string): Promise<{ state: Record<string, unknown>; snapshot: string | null }> {
  const row = await privateDb().prepare("SELECT state_json FROM app_team_state WHERE team_id=?").bind(teamId).first<PrivateRow>();
  if (!row?.state_json) return { state: {}, snapshot: null };
  const snapshot = String(row.state_json);
  try {
    const value = JSON.parse(snapshot);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid workspace document.");
    return { state: value as Record<string, unknown>, snapshot };
  } catch {
    throw new Error("Workspace state is invalid; refusing to replace its evidence.");
  }
}

/** Compare the exact document read, so concurrent writes cannot erase evidence. */
export async function saveWorkspaceState(teamId: string, state: Record<string, unknown>, expectedSnapshot: string | null): Promise<string> {
  const next = JSON.stringify(state);
  const db = privateDb();
  const row = expectedSnapshot === null
    ? await db.prepare("INSERT OR IGNORE INTO app_team_state(team_id,state_json,updated_at) VALUES(?,?,?) RETURNING team_id")
      .bind(teamId, next, nowIso()).first<PrivateRow>()
    : await db.prepare("UPDATE app_team_state SET state_json=?,updated_at=? WHERE team_id=? AND state_json=? RETURNING team_id")
      .bind(next, nowIso(), teamId, expectedSnapshot).first<PrivateRow>();
  if (!row) throw new WorkspaceConflictError();
  return next;
}

export function jsonValue(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
