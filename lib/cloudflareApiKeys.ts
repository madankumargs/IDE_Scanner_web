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
  await privateDb().prepare("INSERT INTO app_workspace_api_keys(id,team_id,label,key_prefix,key_hash,scopes_json,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)").bind(id, input.teamId, input.label, input.keyPrefix, input.keyHash, JSON.stringify(scopes), input.createdBy, createdAt).run();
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
      env?.ABSCISSA_FRESH_SCAN_GENERATION === "1" || process.env.ABSCISSA_FRESH_SCAN_GENERATION === "1") return privateDb();
  return null;
}

export async function authenticateCloudflareApiKey(raw: string, requiredScope?: ApiKeyScope): Promise<{ teamId: string; keyId: string; scopes: ApiKeyScope[] } | null> {
  const db = apiKeyDb();
  if (!db) return null;
  const now = nowIso();
  // A matching revoked, expired or malformed credential is an explicit
  // negative; never let a second provider reinterpret it as a valid key.
  const row = await db.prepare("SELECT id,team_id,scopes_json,CASE WHEN revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) THEN 1 ELSE 0 END AS active FROM app_workspace_api_keys WHERE key_hash=? LIMIT 1").bind(now,hashApiKey(raw)).first<Record<string, unknown>>();
  if (!row) return null;
  const id = String(row.id || ""), teamId = String(row.team_id || "");
  const scopes = Number(row.active) === 1 && id && teamId ? parseScopes(row.scopes_json) : [];
  const result = { teamId, keyId: id, scopes };
  if (!scopes.length || (requiredScope && !scopes.includes(requiredScope))) return result;
  await db.batch([
    db.prepare("UPDATE app_workspace_api_keys SET last_used_at=? WHERE id=?").bind(now,id),
    db.prepare("INSERT INTO app_api_key_usage(key_id,day,requests) VALUES(?,?,1) ON CONFLICT(key_id,day) DO UPDATE SET requests=requests+1").bind(id,now.slice(0,10)),
  ]);
  return result;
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
