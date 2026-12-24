import { NextResponse } from "next/server";
import { authenticated } from "@/lib/auth";
import { requireTeamRole } from "@/lib/teams";
import { serviceDb } from "@/lib/supabase";
import { baselineEligible, monitoringRegistry } from "@/lib/teamMonitoring";
import { requireEntitlement } from "@/lib/entitlements";
import { getWorkspaceState, saveState } from "@/lib/cloudflareWorkspace";
import { getCloudflareRegistryCatalogExtension, getCloudflareRegistryProduct } from "@/lib/cloudflareRegistry";
import { resolveMarketplaceExtension, resolveMarketplaceSource } from "@/lib/marketplace";
import { nowIso } from "@/lib/cloudflarePrivate";
import { getCloudflareAccessibleScanIdentity } from "@/lib/cloudflareScanAccess";
import { getVersionScanProduct } from "@/lib/productData";
import { serverDb } from "@/lib/supabaseServer";
import { teamApiError } from "@/lib/teamApiError";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { user, provider } = await authenticated(request); const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin", "analyst", "viewer"]);
    if (provider === "cloudflare") {
      const state = await getWorkspaceState(id);
      const monitoring = state.monitoring && typeof state.monitoring === "object" && !Array.isArray(state.monitoring)
        && ["healthy", "degraded", "unknown"].includes(String(state.monitoring.status))
        ? state.monitoring as Record<string, unknown>
        : null;
      return NextResponse.json({ items: state.watchlist, health: monitoring || { status: "unknown", last_checked_at: null, next_check_at: null, cadence_hours: 6, error: "Monitoring has not completed its first scheduled check." } });
    }
    const db=serviceDb();
    const [{ data, error }, refreshResult] = await Promise.all([
      db.from("team_watchlist_items").select("extension_id,created_at,baseline_version,baseline_artifact_sha256,monitoring_state,last_observed_version,last_event_at,extensions(display_name,icon_url)").eq("team_id", id).order("created_at", { ascending: false }),
      db.from("registry_refreshes").select("registry,status,started_at,completed_at,error").order("started_at", { ascending: false }).limit(6),
    ]);
    if (error) throw error;
    const latest=new Map<string,Record<string,unknown>>();
    for(const row of (refreshResult.data||[]) as Array<Record<string,unknown>>){const registry=String(row.registry||"");if(registry&&!latest.has(registry))latest.set(registry,row)}
    const refreshes=[...latest.values()]; const completed=refreshes.map((row)=>String(row.completed_at||"")).filter(Boolean).sort().at(-1)||null;
    const failed=refreshes.find((row)=>String(row.status)==="failed"); const next=completed?new Date(new Date(completed).getTime()+6*60*60*1000).toISOString():null;
    return NextResponse.json({ items: data || [], health:{status:failed?"degraded":completed?"healthy":"unknown",last_checked_at:completed,next_check_at:next,cadence_hours:6,error:failed?String(failed.error||"A registry refresh failed."):null} });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Team watchlist lookup failed." }, { status: 403 }); }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { user, provider } = await authenticated(request); const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin", "analyst"]);
    const body = await request.json(); const extensionId = typeof body.extension_id === "string" ? body.extension_id.trim() : "";
    const baselineScanId = typeof body.baseline_scan_id === "string" ? body.baseline_scan_id.trim() : "";
    const requestedVersion = typeof body.version === "string" ? body.version.trim() : "";
    const requestedRegistry = monitoringRegistry(body.registry);
    if (body.registry != null && !requestedRegistry) return NextResponse.json({ error: "A valid registry source is required." }, { status: 400 });
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(extensionId)) return NextResponse.json({ error: "A valid extension id is required." }, { status: 400 });
    if (baselineScanId && !/^[0-9a-f-]{36}$/i.test(baselineScanId)) return NextResponse.json({ error: "A valid completed baseline scan is required." }, { status: 400 });
    if (requestedVersion && requestedVersion.length > 256) return NextResponse.json({ error: "The extension version is invalid." }, { status: 400 });
    if (provider === "cloudflare") {
      const product = await getCloudflareRegistryProduct<{ extension?: Record<string, unknown>; versions?: Array<Record<string, unknown>> }>(extensionId);
      let extension = product?.extension || await getCloudflareRegistryCatalogExtension<Record<string, unknown>>(extensionId);
      let versions = product?.versions || [];
      const catalogRegistry = monitoringRegistry(extension?.registry)
        || monitoringRegistry(versions.find(version => version.is_latest)?.registry);
      let baseline: Record<string, unknown> | null = null;
      if (baselineScanId) {
        const identity = await getCloudflareAccessibleScanIdentity(baselineScanId, user.id);
        const version = requestedVersion || String(identity?.version || "");
        const accessible = version ? await getVersionScanProduct(extensionId, version, baselineScanId, undefined, { authorizedUserId: user.id }) : null;
        const report = accessible?.scan as Record<string, unknown> | undefined;
        if (!report || String(report.id) !== baselineScanId || (identity && String(identity.extension_id).toLowerCase() !== extensionId.toLowerCase())) return NextResponse.json({ error: "This baseline report is not available to you." }, { status: 404 });
        baseline = report;
        if (!baselineEligible(baseline)) return NextResponse.json({ error: "This report is not a complete exact-artifact baseline yet." }, { status: 400 });
        if (requestedVersion && String(baseline.version) !== requestedVersion) return NextResponse.json({ error: "The baseline scan does not match the selected version." }, { status: 400 });
      }
      const baselineArtifact = baseline?.artifact_identity;
      const baselineIdentity = baselineArtifact && typeof baselineArtifact === "object"
        ? baselineArtifact as Record<string, unknown> : null;
      const baselineRegistry = baselineIdentity?.original_registry_artifact === false
        ? null : monitoringRegistry(baselineIdentity?.registry);
      if (requestedRegistry && baselineRegistry && requestedRegistry !== baselineRegistry) {
        return NextResponse.json({ error: "The selected baseline report is from a different registry." }, { status: 409 });
      }
      // A catalog row describes its own provider, not the source of an
      // arbitrary historical report with a colliding extension ID.
      if (baseline && !baselineRegistry) {
        return NextResponse.json({ error: "This baseline does not identify the chosen registry. Add the watch without this baseline to monitor that source." }, { status: 409 });
      }
      let registry = requestedRegistry || baselineRegistry || catalogRegistry;
      if (baselineRegistry && registry === baselineRegistry && (!extension || catalogRegistry !== registry)) {
        // An authorized exact report establishes its own source. Do not use a
        // colliding public product's versions or metadata from another source.
        extension = { id: extensionId, display_name: extensionId, icon_url: "" };
        versions = [{ version: baseline?.version }];
      } else if (!extension || !registry || catalogRegistry !== registry) {
        try {
          const marketplace = registry
            ? await resolveMarketplaceSource(extensionId, registry)
            : await resolveMarketplaceExtension(extensionId);
          const resolvedRegistry = monitoringRegistry(marketplace?.registry);
          if (!marketplace || !resolvedRegistry || (registry && registry !== resolvedRegistry)
            || marketplace.extension_id.toLowerCase() !== extensionId.toLowerCase()) {
            throw new Error("Exact registry identity not found.");
          }
          extension = { id: marketplace.extension_id, display_name: marketplace.display_name, icon_url: marketplace.icon_url };
          versions = [{ version: marketplace.version, is_latest: true }];
          registry = resolvedRegistry;
        } catch {
          return NextResponse.json({ error: "The extension could not be verified in the selected registry." }, { status: 404 });
        }
      }
      if (!registry || !extension) return NextResponse.json({ error: "A confirmed registry source is required for monitoring." }, { status: 409 });
      const state = await getWorkspaceState(id);
      const existing = state.watchlist.find((item) => String(item.extension_id).toLowerCase() === extensionId.toLowerCase());
      if (existing) {
        const existingVersion = existing.baseline_version || existing.requested_baseline_version;
        if ((baselineScanId && existing.baseline_scan_id && existing.baseline_scan_id !== baselineScanId) || (requestedVersion && existingVersion && existingVersion !== requestedVersion)) return NextResponse.json({ error: "This extension is already monitored from another baseline. Review the existing watch before changing it." }, { status: 409 });
        const existingRegistry = monitoringRegistry(existing.registry);
        if (existingRegistry && existingRegistry !== registry) return NextResponse.json({ error: "This extension is already monitored in another registry. Remove the existing watch before selecting a different source." }, { status: 409 });
        let changed = false;
        if (!existingRegistry) {
          existing.registry = registry;
          changed = true;
        }
        if (baseline && !existing.baseline_scan_id) {
          Object.assign(existing, { baseline_scan_id: baselineScanId, baseline_version: baseline.version, baseline_artifact_sha256: baseline.artifact_sha256, monitoring_state: "monitoring" });
          changed = true;
        }
        if (changed) await saveState(id, state);
        return NextResponse.json(existing, { status: 200 });
      }
      const selected = String(baseline?.version || requestedVersion || (versions.find((version) => version.is_latest) || versions[0])?.version || extension.latest_version || "");
      const canonicalId = typeof extension.id === "string" && extension.id.toLowerCase() === extensionId.toLowerCase() ? extension.id : extensionId;
      const item = { extension_id: canonicalId, registry, created_at: nowIso(), baseline_scan_id: baseline ? baselineScanId : null, baseline_version: baseline ? selected : null, requested_baseline_version: selected || null, baseline_artifact_sha256: baseline?.artifact_sha256 || null, monitoring_state: baseline ? "monitoring" : "baseline_pending", last_observed_version: selected || null, last_event_at: nowIso(), extensions: { display_name: String(extension.display_name || extensionId), icon_url: String(extension.icon_url || "") } };
      state.watchlist.unshift(item);
      await saveState(id, state);
      return NextResponse.json(item, { status: 201 });
    }
    const db = serviceDb(); const { data: registeredExtension, error: extensionError } = await db.from("extensions").select("id,registry").ilike("id", extensionId).maybeSingle();
    if (extensionError) throw extensionError;
    let extension = registeredExtension;
    if (extension && requestedRegistry && monitoringRegistry(extension.registry) !== requestedRegistry) {
      return NextResponse.json({ error: "This extension is registered in a different or unconfirmed registry." }, { status: 409 });
    }
    if (!extension) {
      const marketplace = requestedRegistry ? await resolveMarketplaceSource(extensionId, requestedRegistry) : await resolveMarketplaceExtension(extensionId);
      const resolvedRegistry = monitoringRegistry(marketplace?.registry);
      if (!marketplace || !resolvedRegistry || marketplace.extension_id.toLowerCase() !== extensionId.toLowerCase() || (requestedRegistry && resolvedRegistry !== requestedRegistry)) {
        return NextResponse.json({ error: "The extension could not be verified in the selected registry." }, { status: 404 });
      }
      const registered = await db.from("extensions").upsert({
        id: marketplace.extension_id,
        name: marketplace.extension_id.split(".").slice(1).join("."),
        display_name: marketplace.display_name,
        publisher: marketplace.publisher,
        description: marketplace.short_description || "",
        registry: resolvedRegistry,
        publisher_verified: marketplace.publisher_verified,
        installs: marketplace.install_count,
        rating: marketplace.rating_average,
        icon_url: marketplace.icon_url || "",
        repository_url: "",
        updated_at: new Date().toISOString(),
      }, { onConflict: "id" });
      if (registered.error) throw registered.error;
      extension = { id: marketplace.extension_id, registry: resolvedRegistry };
    }
    const existing = await db.from("team_watchlist_items").select("extension_id,baseline_scan_id,baseline_version").eq("team_id", id).eq("extension_id", extension.id).maybeSingle();
    if (existing.error) throw existing.error;
    if (!existing.data) await requireEntitlement(id, "monitored_extensions", 1);
    let baseline: { id: string; version: string; artifact_sha256: string | null; analysis_status: string; coverage_percent: number | null } | null = null;
    if (baselineScanId) {
      const result = await db.from("scans").select("id,version,artifact_sha256,analysis_status,coverage_percent").eq("id", baselineScanId).eq("extension_id", extension.id).maybeSingle();
      if (result.error) throw result.error;
      baseline = result.data;
      if (!baselineEligible(baseline || {})) return NextResponse.json({ error: "This report is not a complete exact-artifact baseline yet." }, { status: 400 });
      if (requestedVersion && baseline?.version !== requestedVersion) return NextResponse.json({ error: "The baseline scan does not match the selected version." }, { status: 400 });
      const visible = baseline ? await getVersionScanProduct(extension.id, baseline.version, baselineScanId, await serverDb(), { authorizedUserId: user.id }) : null;
      if (!visible || String((visible.scan as Record<string, unknown> | undefined)?.id) !== baselineScanId) return NextResponse.json({ error: "This baseline report is not available to you." }, { status: 404 });
    }
    if (existing.data && ((baselineScanId && existing.data.baseline_scan_id && existing.data.baseline_scan_id !== baselineScanId) || (requestedVersion && existing.data.baseline_version && existing.data.baseline_version !== requestedVersion))) return NextResponse.json({ error: "This extension is already monitored from another baseline. Review the existing watch before changing it." }, { status: 409 });
    const write = baseline
      ? db.from("team_watchlist_items").upsert({ team_id: id, extension_id: extension.id, created_by: user.id, baseline_scan_id: baseline.id, baseline_version: baseline.version, baseline_artifact_sha256: baseline.artifact_sha256, monitoring_state: "monitoring", last_observed_version: baseline.version, last_event_at: new Date().toISOString() }, { onConflict: "team_id,extension_id" })
      : db.from("team_watchlist_items").upsert({ team_id: id, extension_id: extension.id, created_by: user.id }, { onConflict: "team_id,extension_id" });
    const { data, error } = await write.select("extension_id,created_at,baseline_scan_id,baseline_version,baseline_artifact_sha256,monitoring_state").single();
    if (error) throw error;
    return NextResponse.json(data, { status: 201 });
  } catch (error) { const failure = teamApiError(error, "Team watchlist update failed."); return NextResponse.json({ error: failure.error }, { status: failure.status }); }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { user, provider } = await authenticated(request); const { id } = await context.params;
    await requireTeamRole(id, user.id, ["owner", "admin", "analyst"]);
    const extensionId = new URL(request.url).searchParams.get("extension_id") || "";
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/.test(extensionId)) return NextResponse.json({ error: "A valid extension id is required." }, { status: 400 });
    if (provider === "cloudflare") {
      const state = await getWorkspaceState(id);
      const before = state.watchlist.length;
      state.watchlist = state.watchlist.filter((item) => String(item.extension_id).toLowerCase() !== extensionId.toLowerCase());
      if (state.watchlist.length === before) return NextResponse.json({ error: "Team watchlist item not found." }, { status: 404 });
      await saveState(id, state);
      return new NextResponse(null, { status: 204 });
    }
    const { data, error } = await serviceDb().from("team_watchlist_items").delete().eq("team_id", id).ilike("extension_id", extensionId).select("extension_id").maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "Team watchlist item not found." }, { status: 404 });
    return new NextResponse(null, { status: 204 });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "Team watchlist update failed." }, { status: 403 }); }
}
