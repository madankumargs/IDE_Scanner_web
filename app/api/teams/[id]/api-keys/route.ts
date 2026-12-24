import { NextResponse } from "next/server";
import { generateApiKey } from "@/lib/apiKeys";
import { authenticated } from "@/lib/auth";
import { teamApiError } from "@/lib/teamApiError";
import { requireTeamRole } from "@/lib/teams";
import { serviceDb } from "@/lib/supabase";
import { workspaceEntitlements } from "@/lib/entitlements";
import { API_KEY_SCOPES, LEGACY_API_KEY_SCOPES, parseScopeList, countActiveCloudflareApiKeys, createCloudflareApiKey, listCloudflareApiKeys, revokeCloudflareApiKey } from "@/lib/cloudflareApiKeys";

export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

const MAX_KEYS_PER_TEAM = 10;

export async function GET(request: Request, context: Context) {
  try {
    const { user, provider } = await authenticated(request);
    const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin", "analyst", "viewer"]);
    if (provider === "cloudflare") return NextResponse.json({ api_keys: await listCloudflareApiKeys(id) }, { headers: { "Cache-Control": "private, no-store" } });
    const db = serviceDb();
    const { data, error } = await db
      .from("api_keys")
      .select("id,label,key_prefix,last_used_at,revoked_at,created_at")
      .eq("team_id", id)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return NextResponse.json(
      { api_keys: (data || []).map((key) => ({ ...key, scopes: [...LEGACY_API_KEY_SCOPES] })) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    const failure = teamApiError(error, "API keys are temporarily unavailable.");
    return NextResponse.json({ error: failure.error }, { status: failure.status });
  }
}

export async function POST(request: Request, context: Context) {
  try {
    const { user, provider } = await authenticated(request);
    const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin"]);

    if (provider !== "cloudflare") {
      const entitlements = await workspaceEntitlements(id);
      if (entitlements.plan === "free") {
      return NextResponse.json(
        { error: "API keys are available on the Team plan and above. Upgrade to generate one." },
        { status: 403, },
      );
      }
    }

    const payload: unknown = await request.json().catch(() => null);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return NextResponse.json({ error: "Provide a JSON object with a key label and optional scopes." }, { status: 400 });
    const body = payload as Record<string, unknown>;
    const label = String(body.label || "").trim();
    if (!label || label.length > 80) {
      return NextResponse.json({ error: "Key label must be between 1 and 80 characters." }, { status: 400 });
    }

    // Older clients (including the workspace UI) send only a label. Their
    // provider-specific default remains explicit; supplied scopes never widen.
    const scopes = Object.prototype.hasOwnProperty.call(body, "scopes")
      ? parseScopeList(body.scopes)
      : [...(provider === "cloudflare" ? API_KEY_SCOPES : LEGACY_API_KEY_SCOPES)];
    if (!scopes.length) return NextResponse.json({ error: "Scopes must be a non-empty array of known permissions: gate:read, collector:write." }, { status: 400 });
    if (provider !== "cloudflare" && scopes.some(scope => !LEGACY_API_KEY_SCOPES.includes(scope))) return NextResponse.json({ error: "This workspace provider supports only gate:read API keys." }, { status: 400 });

    if (provider === "cloudflare") {
      if (await countActiveCloudflareApiKeys(id) >= MAX_KEYS_PER_TEAM) return NextResponse.json({ error: `This workspace already has ${MAX_KEYS_PER_TEAM} active API keys. Revoke one before creating another.` }, { status: 403 });
      const { raw, prefix, hash } = generateApiKey();
      const apiKey = await createCloudflareApiKey({ teamId: id, label, keyPrefix: prefix, keyHash: hash, scopes, createdBy: user.id });
      return NextResponse.json({ api_key: { ...apiKey, key: raw } }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
    }
    const db = serviceDb();
    const { count, error: countError } = await db
      .from("api_keys")
      .select("id", { count: "exact", head: true })
      .eq("team_id", id)
      .is("revoked_at", null);
    if (countError) throw countError;
    if ((count || 0) >= MAX_KEYS_PER_TEAM) {
      return NextResponse.json(
        { error: `This workspace already has ${MAX_KEYS_PER_TEAM} active API keys. Revoke one before creating another.` },
        { status: 403 },
      );
    }

    const { raw, prefix, hash } = generateApiKey();
    const { data, error } = await db
      .from("api_keys")
      .insert({ team_id: id, label, key_prefix: prefix, key_hash: hash, created_by: user.id })
      .select("id,label,key_prefix,created_at")
      .single();
    if (error || !data) throw new Error("API key issuance could not be confirmed.");
    return NextResponse.json({ api_key: { ...data, scopes: [...LEGACY_API_KEY_SCOPES], key: raw } }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const failure = teamApiError(error, "API keys are temporarily unavailable.");
    return NextResponse.json({ error: failure.error }, { status: failure.status });
  }
}

export async function DELETE(request: Request, context: Context) {
  try {
    const { user, provider } = await authenticated(request);
    const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin"]);
    const url = new URL(request.url);
    const keyId = url.searchParams.get("key_id") || "";
    if (!keyId) return NextResponse.json({ error: "key_id is required." }, { status: 400 });
    if (provider === "cloudflare") {
      if (!await revokeCloudflareApiKey(id, keyId)) return NextResponse.json({ error: "Active API key not found in this workspace." }, { status: 404 });
      return NextResponse.json({ revoked: true });
    }
    const db = serviceDb();
    const { data, error } = await db
      .from("api_keys")
      .update({ revoked_at: new Date().toISOString() })
      .eq("team_id", id)
      .eq("id", keyId)
      .is("revoked_at", null)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Active API key not found in this workspace." }, { status: 404 });
    return NextResponse.json({ revoked: true });
  } catch (error) {
    const failure = teamApiError(error, "API keys are temporarily unavailable.");
    return NextResponse.json({ error: failure.error }, { status: failure.status });
  }
}
