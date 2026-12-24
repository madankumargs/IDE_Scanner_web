import { randomUUID } from "node:crypto";
import { InvalidNotificationTargetError, NotificationKeyUnavailableError, sealCloudflareTarget } from "./notificationTargetEnvelope";
import { monitoringRegistry, type MonitoringRegistry } from "./teamMonitoring";

type JsonObject = Record<string, unknown>;
// Bound provider subrequests per invocation: four batches of twenty
// Marketplace IDs plus eight individual Open VSX requests. The oldest
// per-watch attempt rotates deferred identities into future checks.
const MARKETPLACE_BATCH_SIZE = 20;
const MAX_MARKETPLACE_IDS = 80;
const MAX_OPEN_VSX_IDS = 8;
const PROVIDER_CONCURRENCY = 3;
const MAX_RELEASE_CHANGES = 8;
const EXTENSION_ID = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const CONCRETE_VERSION = /^[0-9][0-9A-Za-z.+-]{0,127}$/;
type WatchLookup = { extensionId: string; registry: MonitoringRegistry; lastAttempt: string; pending: boolean };

/**
 * Reconcile Cloudflare workspace watches with their bound upstream provider.
 * The published catalog is report evidence, not a live release observation.
 *
 * The Supabase catalog refresh already emits release events in SQL. D1 stores
 * private workspace state as a JSON document, so the scheduled Worker needs a
 * small equivalent bridge. It only advances last_observed_version and appends
 * a release queue item; it may mark an exact badge stale, but never rewrites its historical report.
 */
export async function reconcileCloudflareBadgeHealth(
  db: D1Database,
  now = new Date().toISOString(),
  encryptionKey = "",
): Promise<{ teams_checked: number; teams_changed: number; releases_detected: number }> {
  const teams = await db
    .prepare("SELECT team_id,state_json FROM app_team_state")
    .bind()
    .all<{ team_id: string; state_json: string }>();
  const teamStates = teams.results.map(team => ({ team, state: parseState(team.state_json) }));
  const watched = new Map<string, WatchLookup>();
  for (const { state } of teamStates) {
    for (const watch of array(state.watchlist)) {
      const extensionId = stringValue(watch.extension_id);
      const source = monitoringRegistry(watch.registry);
      if (!source || !EXTENSION_ID.test(extensionId)) continue;
      const key = watchKey(source, extensionId);
      const lastAttempt = stringValue(watch.last_registry_attempt_at);
      const existing = watched.get(key);
      const pending = Boolean(stringValue(watch.pending_observed_version));
      // At least one workspace waiting for this identity makes it eligible
      // earlier; one lookup then serves every same-provider duplicate.
      if (!existing || lastAttempt < existing.lastAttempt) {
        watched.set(key, { extensionId, registry: source, lastAttempt, pending: pending || Boolean(existing?.pending) });
      } else if (pending) {
        existing.pending = true;
      }
    }
  }
  const ordered = [...watched.values()].sort((left, right) =>
    left.lastAttempt.localeCompare(right.lastAttempt) || Number(right.pending) - Number(left.pending) ||
    watchKey(left.registry, left.extensionId).localeCompare(watchKey(right.registry, right.extensionId)),
  );
  const marketplaceIds = ordered.filter(watch => watch.registry === "vs-marketplace").slice(0, MAX_MARKETPLACE_IDS).map(watch => watch.extensionId);
  const openVsxIds = ordered.filter(watch => watch.registry === "openvsx").slice(0, MAX_OPEN_VSX_IDS).map(watch => watch.extensionId);
  const attempted = new Set([
    ...marketplaceIds.map(id => watchKey("vs-marketplace", id)),
    ...openVsxIds.map(id => watchKey("openvsx", id)),
  ]);
  // Separate provider phases share the same connection concurrency ceiling.
  const marketplaceVersions = await fetchMarketplaceVersions(marketplaceIds);
  const openVsxVersions = await fetchOpenVsxVersions(openVsxIds);
  let teamsChanged = 0;
  let releasesDetected = 0;
  let releaseChangesRemaining = MAX_RELEASE_CHANGES;
  // Metadata observations can be much cheaper than release-event writes.
  // Service deferred changes first, and keep a bounded mutation wave.
  const hasPending = (state: JsonObject) => array(state.watchlist).some(watch => Boolean(stringValue(watch.pending_observed_version)));
  teamStates.sort((left, right) => Number(hasPending(right.state)) - Number(hasPending(left.state)));
  for (const { team, state } of teamStates) {
    const watchlist = array(state.watchlist);
    if (!watchlist.length) continue;
    let unresolved = 0;
    let unknownSource = 0;
    let deferred = 0;
    let checked = 0;
    for (const watch of watchlist) {
      const id = stringValue(watch.extension_id);
      const source = monitoringRegistry(watch.registry);
      if (!source || !EXTENSION_ID.test(id)) {
        unknownSource += 1;
        continue;
      }
      if (!attempted.has(watchKey(source, id))) {
        deferred += 1;
        continue;
      }
      watch.last_registry_attempt_at = now;
      const versions = source === "openvsx" ? openVsxVersions : marketplaceVersions;
      if (!versions.has(id.toLowerCase())) {
        unresolved += 1;
        continue;
      }
      checked += 1;
      // Only a successful exact upstream lookup updates this timestamp.
      // This is release metadata, not a completed scan or artifact digest.
      watch.last_registry_checked_at = now;
    }
    const errors = [
      ...(unknownSource ? [`${unknownSource} monitored extension${unknownSource === 1 ? " has" : "s have"} no confirmed registry identity.`] : []),
      ...(unresolved ? [`Could not check ${unresolved} monitored extension${unresolved === 1 ? "" : "s"} during the last registry check.`] : []),
      ...(deferred ? [`${deferred} monitored extension${deferred === 1 ? " was" : "s were"} deferred by the provider lookup budget.`] : []),
    ];
    const monitoring = {
      status: unknownSource === watchlist.length ? "unknown" : errors.length ? "degraded" : "healthy",
      last_checked_at: now,
      next_check_at: new Date(new Date(now).getTime() + 6 * 60 * 60 * 1000).toISOString(),
      cadence_hours: 6,
      checked_count: checked,
      unavailable_count: unresolved,
      unknown_source_count: unknownSource,
      deferred_count: deferred,
      deferred_release_count: 0,
      deferred_notification_target_count: 0,
      error: errors.length ? errors.join(" ") : null,
    };
    const releaseEvents = array(state.release_events);
    const audit = array(state.audit);
    const alerts = array(state.alerts);
    let changed = false;
    let teamReleasesDetected = 0;

    const pendingFirst = [...watchlist].sort((left, right) => Number(Boolean(stringValue(right.pending_observed_version))) - Number(Boolean(stringValue(left.pending_observed_version))));
    for (const watch of pendingFirst) {
      const extensionId = stringValue(watch.extension_id);
      const registry = monitoringRegistry(watch.registry);
      if (!registry) continue;
      const latestVersion = registry === "openvsx"
        ? openVsxVersions.get(extensionId.toLowerCase())
        : marketplaceVersions.get(extensionId.toLowerCase());
      const observedVersion = stringValue(watch.last_observed_version || watch.baseline_version);
      if (!extensionId || !latestVersion) continue;
      if (latestVersion === observedVersion) {
        delete watch.pending_observed_version;
        delete watch.pending_observed_at;
        continue;
      }
      if (!observedVersion) {
        // Establish the first observation without inventing a release-change
        // event or replacing a pending historical baseline.
        watch.last_observed_version = latestVersion;
        delete watch.pending_observed_version;
        delete watch.pending_observed_at;
        changed = true;
        continue;
      }
      if (releaseChangesRemaining <= 0) {
        // Preserve the previous observed release until the queued release
        // event can be written. Re-resolve this provider on the next run.
        watch.pending_observed_version = latestVersion;
        watch.pending_observed_at = now;
        monitoring.deferred_release_count += 1;
        continue;
      }
      const alreadyQueued = releaseEvents.some((event) =>
        stringValue(event.extension_id).toLowerCase() === extensionId.toLowerCase()
        && stringValue(event.target_version) === latestVersion
        && (!monitoringRegistry(event.registry) || monitoringRegistry(event.registry) === registry)
        && (!stringValue(watch.created_at) || !stringValue(event.created_at) || stringValue(event.created_at) >= stringValue(watch.created_at))
        && stringValue(event.state) !== "superseded",
      );

      // Validate the new queue destinations before advancing the watch or
      // performing badge writes. Invalid/missing key leaves this release retryable.
      let channels: Array<{ channel: JsonObject; target: string }>;
      try {
        channels = alreadyQueued || jsonObject(state.preferences).release_alerts === false ? [] : array(state.channels)
          .filter(channel => channel.enabled !== false && stringValue(channel.target))
          .map(channel => ({ channel, target: sealCloudflareTarget(stringValue(channel.target), encryptionKey) }));
      } catch (error) {
        if (!(error instanceof InvalidNotificationTargetError || error instanceof NotificationKeyUnavailableError)) throw error;
        // This watch remains pending; other teams and watches keep progressing.
        watch.pending_observed_version = latestVersion;
        watch.pending_observed_at = now;
        monitoring.deferred_notification_target_count += 1;
        continue;
      }
      releaseChangesRemaining -= 1;
      delete watch.pending_observed_version;
      delete watch.pending_observed_at;

      watch.last_observed_version = latestVersion;
      watch.last_event_at = now;
      changed = true;

      const badgeRows = await db
        .prepare("SELECT id,extension_id,version,status FROM app_team_badges WHERE team_id=? AND extension_id=? AND status IN ('ready','stale')")
        .bind(team.team_id, extensionId)
        .all<Record<string, unknown>>();
      for (const badge of badgeRows.results) {
        if (String(badge.status) !== "ready" || String(badge.version) === latestVersion) continue;
        await db
          .prepare("UPDATE app_team_badges SET status='stale',updated_at=? WHERE id=? AND team_id=? AND status='ready'")
          .bind(now, String(badge.id), team.team_id)
          .run();
      }

      if (alreadyQueued) continue;

      releaseEvents.unshift({
        id: randomUUID(),
        team_id: team.team_id,
        extension_id: extensionId,
        baseline_version: stringOrNull(watch.baseline_version),
        target_version: latestVersion,
        registry,
        state: "release_detected",
        materiality: "analysis_unavailable",
        error: null,
        created_at: now,
        updated_at: now,
      });
      audit.unshift({
        event_id: randomUUID(),
        workspace_id: team.team_id,
        actor_id: null,
        action: "team_release_detected",
        object_type: "badge",
        object_id: `release:${extensionId}@${latestVersion}`,
        extension_id: extensionId,
        version: latestVersion,
        previous_state: { last_observed_version: observedVersion },
        resulting_state: { last_observed_version: latestVersion },
        rationale: null,
        risk_level: null,
        receipt_id: randomUUID(),
        occurred_at: now,
      });
      const alertId = randomUUID();
      const alert = {
        id: alertId,
        team_id: team.team_id,
        extension_id: extensionId,
        version: latestVersion,
        kind: "release_detected",
        severity: "INFORMATIONAL",
        state: "unread",
        title: `New release detected: ${extensionId}@${latestVersion}`,
        summary: "A watched release changed. Refresh the exact badge after reviewing its new report.",
        metadata: { release_event: true, registry, baseline_version: observedVersion, badge_refresh_recommended: true },
        dedupe_key: `release:${registry}:${extensionId.toLowerCase()}@${latestVersion}`,
        created_at: now,
      };
      const preferences = jsonObject(state.preferences);
      if (preferences.release_alerts !== false) {
        const existingAlert = alerts.some((item) => String(item.dedupe_key) === alert.dedupe_key);
        if (!existingAlert) alerts.unshift(alert);
        for (const { channel, target } of channels) {
          const payload = {
            provider: String(channel.kind || "generic_webhook"),
            event: "guardrails.badge_refresh_recommended",
            team_id: team.team_id,
            extension_id: extensionId,
            baseline_version: observedVersion,
            target_version: latestVersion,
            registry,
            message: alert.summary,
            badge_refresh_recommended: true,
          };
          const deliveryKey = `badge-release:${team.team_id}:${registry}:${extensionId.toLowerCase()}:${latestVersion}:${String(channel.id)}`;
          const existingDelivery = await db.prepare("SELECT id FROM app_notification_deliveries WHERE team_id=? AND (delivery_key=? OR payload_json LIKE ?) LIMIT 1")
            .bind(team.team_id, deliveryKey, `%${deliveryKey}%`).first<Record<string, unknown>>();
          if (!existingDelivery) {
            await db.prepare("INSERT OR IGNORE INTO app_notification_deliveries(id,team_id,kind,target,payload_json,status,attempts,next_attempt_at,created_at,delivery_key) VALUES(?,?,?,?,?,?,?,?,?,?)")
              .bind(randomUUID(), team.team_id, String(channel.kind || "generic_webhook"), target, JSON.stringify({ ...payload, delivery_key: deliveryKey }), "pending", 0, now, now, deliveryKey).run();
          }
        }
      }
      teamReleasesDetected += 1;
    }

    if (monitoring.deferred_release_count) {
      monitoring.status = "degraded";
      const pending = `${monitoring.deferred_release_count} release change${monitoring.deferred_release_count === 1 ? " was" : "s were"} deferred by the release-event budget.`;
      monitoring.error = [monitoring.error, pending].filter(Boolean).join(" ");
    }
    if (monitoring.deferred_notification_target_count) {
      monitoring.status = "degraded";
      monitoring.error = [monitoring.error, "A release notification is deferred because its target or encryption configuration is unavailable."].filter(Boolean).join(" ");
    }
    if (!changed) {
      // A successful scheduled check is useful evidence even when upstream
      // has no newer release. Keep per-watch attempts and observations
      // separate, and record workspace health even without a release event.
      state.watchlist = watchlist;
      state.monitoring = monitoring;
      await db
        .prepare("UPDATE app_team_state SET state_json=?,updated_at=? WHERE team_id=? AND state_json=?")
        .bind(JSON.stringify(state), now, team.team_id, team.state_json)
        .run();
      continue;
    }
    state.watchlist = watchlist;
    state.release_events = releaseEvents.slice(0, 200);
    state.alerts = alerts.slice(0, 200);
    state.audit = audit.slice(0, 500);
    state.monitoring = monitoring;
    const saved = await db
      .prepare("UPDATE app_team_state SET state_json=?,updated_at=? WHERE team_id=? AND state_json=?")
      .bind(JSON.stringify(state), now, team.team_id, team.state_json)
      .run() as { meta?: { changes?: number } };
    // A concurrent user mutation won. Leave that document intact; the next
    // scheduled check retries this release using its deduplicated delivery key.
    if (saved.meta?.changes === 0) continue;
    teamsChanged += 1;
    releasesDetected += teamReleasesDetected;
  }

  return { teams_checked: teams.results.length, teams_changed: teamsChanged, releases_detected: releasesDetected };
}

function watchKey(registry: MonitoringRegistry, extensionId: string): string {
  return `${registry}:${extensionId.toLowerCase()}`;
}

async function boundedLookups<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let index = 0; index < items.length; index += PROVIDER_CONCURRENCY) {
    await Promise.allSettled(items.slice(index, index + PROVIDER_CONCURRENCY).map(run));
  }
}

async function fetchMarketplaceVersions(extensionIds: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const batches: string[][] = [];
  for (let index = 0; index < extensionIds.length; index += MARKETPLACE_BATCH_SIZE) {
    batches.push(extensionIds.slice(index, index + MARKETPLACE_BATCH_SIZE));
  }
  await boundedLookups(batches, async (batch) => {
    const response = await fetch("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery?api-version=7.2-preview.1", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
      // Each filter is a separate query and the matching result has the same
      // index in the response. Do not combine unrelated names in one filter.
      body: JSON.stringify({ filters: batch.map(id => ({
        criteria: [{ filterType: 7, value: id }, { filterType: 8, value: "Microsoft.VisualStudio.Code" }],
        pageNumber: 1, pageSize: 1,
      })), flags: 914 }),
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return;
    const payload = await response.json() as { results?: Array<{ extensions?: Array<{ publisher?: { publisherName?: string }; extensionName?: string; versions?: Array<{ version?: string }> }> }> };
    for (const [index, expectedId] of batch.entries()) {
      const matches = (payload.results?.[index]?.extensions || []).filter(extension =>
        `${stringValue(extension.publisher?.publisherName)}.${stringValue(extension.extensionName)}`.toLowerCase() === expectedId.toLowerCase(),
      );
      const versions = new Set(matches.map(extension => stringValue(extension.versions?.[0]?.version)));
      if (versions.size === 1) {
        const version = [...versions][0];
        if (CONCRETE_VERSION.test(version)) result.set(expectedId.toLowerCase(), version);
      }
    }
  });
  return result;
}

async function fetchOpenVsxVersions(extensionIds: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  await boundedLookups(extensionIds, async (extensionId) => {
    const [publisher, ...nameParts] = extensionId.split(".");
    const name = nameParts.join(".");
    if (!publisher || !name) return;
    const response = await fetch(
      `https://open-vsx.org/api/${encodeURIComponent(publisher)}/${encodeURIComponent(name)}`,
      { cache: "no-store", signal: AbortSignal.timeout(12_000) },
    );
    if (!response.ok) return;
    const payload = await response.json() as { namespace?: unknown; name?: unknown; version?: unknown };
    const version = stringValue(payload.version);
    if (stringValue(payload.namespace).toLowerCase() === publisher.toLowerCase()
      && stringValue(payload.name).toLowerCase() === name.toLowerCase()
      && CONCRETE_VERSION.test(version)) {
      result.set(extensionId.toLowerCase(), version);
    }
  });
  return result;
}

function parseState(value: string): JsonObject {
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid workspace document");
    return parsed as JsonObject;
  } catch {
    throw new Error("Workspace state is invalid; refusing to replace it during monitoring.");
  }
}

function jsonObject(value: unknown): JsonObject {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

function array(value: unknown): JsonObject[] {
  return Array.isArray(value)
    ? value.filter((item): item is JsonObject => Boolean(item && typeof item === "object" && !Array.isArray(item)))
    : [];
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function stringOrNull(value: unknown): string | null {
  const result = stringValue(value);
  return result || null;
}
