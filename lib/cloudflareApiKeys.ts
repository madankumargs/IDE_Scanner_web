import "server-only";

import { hashApiKey } from "@/lib/apiKeys";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { newId, nowIso, privateDb } from "@/lib/cloudflarePrivate";

export const API_KEY_SCOPES = ["gate:read", "collector:write"] as const;
export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];
// The compatibility provider has no stored scopes and cannot ingest collector data.
export const LEGACY_API_KEY_SCOPES: readonly ApiKeyScope[] = ["gate:read"];
export type CloudflareApiKey = { id: string; team_id: string; label: string; key_prefix: string; scopes: ApiKeyScope[]; last_used_at: string | null; expires_at?: string | null; revoked_at: string | null; created_at: string };

export async function listCloudflareApiKeys(teamId: string): Promise<CloudflareApiKey[]> {
  const rows = await privateDb().prepare("SELECT id,team_id,label,key_prefix,scopes_json,last_used_at,expires_at,revoked_at,created_at FROM app_workspace_api_keys WHERE team_id=? ORDER BY created_at DESC").bind(teamId).all<Record<string, unknown>>();
  return rows.results.map(toApiKey);
}

export async function countActiveCloudflareApiKeys(teamId: string): Promise<number> {
  const row = await privateDb().prepare("SELECT COUNT(*) AS count FROM app_workspace_api_keys WHERE team_id=? AND revoked_at IS NULL").bind(teamId).first<{ count?: unknown }>();
  return Number(row?.count || 0);
}

export async function createCloudflareApiKey(input: { teamId: string; label: string; keyPrefix: string; keyHash: string; scopes: readonly ApiKeyScope[]; createdBy: string }): Promise<CloudflareApiKey> {
  const scopes = parseScopeList(input.scopes);
  if (!scopes.length) throw new Error("API key requires known scopes.");
  const id = newId();
  const createdAt = nowIso();
  const inserted = await privateDb().prepare("INSERT INTO app_workspace_api_keys(id,team_id,label,key_prefix,key_hash,scopes_json,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(id, input.teamId, input.label, input.keyPrefix, input.keyHash, JSON.stringify(scopes), input.createdBy, createdAt).run();
  if (inserted.success !== true || Number(inserted.meta?.changes) !== 1) throw new Error("API key issuance could not be confirmed.");
  return { id, team_id: input.teamId, label: input.label, key_prefix: input.keyPrefix, scopes, last_used_at: null, revoked_at: null, created_at: createdAt };
}

export async function revokeCloudflareApiKey(teamId: string, keyId: string): Promise<boolean> {
  const result = await privateDb().prepare("UPDATE app_workspace_api_keys SET revoked_at=? WHERE id=? AND team_id=? AND revoked_at IS NULL").bind(nowIso(), keyId, teamId).run();
  return Number(result.meta?.changes || 0) === 1;
}

// Only deployments without a Cloudflare private binding may use compatibility
// authentication by absence. A configured-but-failing D1 source is not a miss.
function apiKeyDb() {
  let env: Record<string, unknown> | undefined;
  try { env = getCloudflareContext().env as unknown as Record<string, unknown>; } catch { /* legacy Node deployment */ }
  if (env?.ABSCISSA_SCAN_DATA || env?.ABSCISSA_REGISTRY ||
      String(env?.ABSCISSA_FRESH_SCAN_GENERATION || "").trim() === "1" || process.env.ABSCISSA_FRESH_SCAN_GENERATION === "1") return privateDb();
  return null;
}

type AuthenticatedCloudflareKey = { teamId: string; keyId: string; scopes: ApiKeyScope[] };
type CloudflareKeyLookup = { status: "absent" | "denied" } | { status: "authenticated"; key: AuthenticatedCloudflareKey };

// Accept the two documented ISO UTC representations, not a date parser's
// rollover normalization or arbitrary text that sorts after a valid date.
function unexpired(value: unknown, now: string) {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const expiry = Date.parse(value);
  return Number.isFinite(expiry) && new Date(expiry).toISOString() === (value.length === 20 ? value.replace("Z", ".000Z") : value) && expiry > Date.parse(now);
}

export async function lookupCloudflareApiKey(raw: string, requiredScope?: ApiKeyScope): Promise<CloudflareKeyLookup> {
  const db = apiKeyDb();
  if (!db) return { status: "absent" };
  const now = nowIso();
  const hash = hashApiKey(raw);
  // A matching revoked, expired or malformed credential is an explicit
  // negative; never let a second provider reinterpret it as a valid key.
  const row = await db.prepare("SELECT id,team_id,scopes_json,revoked_at,expires_at FROM app_workspace_api_keys WHERE key_hash=? LIMIT 1").bind(hash).first<Record<string, unknown>>();
  if (!row) return { status: "absent" };
  const id = String(row.id || ""), teamId = String(row.team_id || "");
  const scopes = row.revoked_at === null && unexpired(row.expires_at, now) && id && teamId ? parseScopes(row.scopes_json) : [];
  if (!scopes.length || (requiredScope && !scopes.includes(requiredScope))) return { status: "denied" };

  // Confirm both writes under the exact same still-active credential. A
  // concurrent revocation/scope edit or partial accounting result is not auth.
  const guard = "id=? AND team_id=? AND key_hash=? AND revoked_at IS NULL AND expires_at IS ? AND scopes_json IS ? AND (expires_at IS NULL OR julianday(expires_at)>julianday('now'))";
  const values = [id,teamId,hash,row.expires_at,row.scopes_json];
  const results = await db.batch([
    db.prepare("UPDATE app_workspace_api_keys SET last_used_at=? WHERE " + guard).bind(now,...values),
    db.prepare("INSERT INTO app_api_key_usage(key_id,day,requests) SELECT id,?,1 FROM app_workspace_api_keys WHERE " + guard + " ON CONFLICT(key_id,day) DO UPDATE SET requests=requests+1").bind(now.slice(0,10),...values),
  ]);
  if (!Array.isArray(results) || results.length !== 2 || results.some(result => result.success !== true || Number(result.meta?.changes) !== 1)) {
    throw new Error("API key usage accounting could not be confirmed.");
  }
  return { status: "authenticated", key: { teamId, keyId: id, scopes } };
}

// Direct consumers get only a real authenticated credential or null; the
// multi-provider authenticator uses lookupCloudflareApiKey to distinguish
// denied from absent and never invokes the compatibility store for denial.
export async function authenticateCloudflareApiKey(raw: string, requiredScope?: ApiKeyScope): Promise<AuthenticatedCloudflareKey | null> {
  const result = await lookupCloudflareApiKey(raw, requiredScope);
  return result.status === "authenticated" ? result.key : null;
}

export function parseScopeList(value: unknown): ApiKeyScope[] {
  if (!Array.isArray(value) || !value.length || !value.every((scope): scope is ApiKeyScope =>
    typeof scope === "string" && API_KEY_SCOPES.includes(scope as ApiKeyScope))) return [];
  return [...new Set(value as ApiKeyScope[])];
}

export function parseScopes(value: unknown): ApiKeyScope[] {
  try { return parseScopeList(typeof value === "string" ? JSON.parse(value) : value); }
  catch { return []; }
}

function toApiKey(row: Record<string, unknown>): CloudflareApiKey {
  return { id: String(row.id), team_id: String(row.team_id), label: String(row.label), key_prefix: String(row.key_prefix), scopes: parseScopes(row.scopes_json), last_used_at: row.last_used_at ? String(row.last_used_at) : null, expires_at: row.expires_at ? String(row.expires_at) : null, revoked_at: row.revoked_at ? String(row.revoked_at) : null, created_at: String(row.created_at) };
}
