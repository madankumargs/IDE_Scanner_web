import {
  deepScanSupportError, isConcreteVersion, marketplaceUrlRegistry, normalizeMarketplaceId,
  resolveMarketplaceSource, type MarketplaceRegistry,
} from "@/lib/marketplace";
import { MAX_ITEMS } from "./config";

export type Selection = { extension_id: string; version?: string; registry?: MarketplaceRegistry };
export type ResolvedItem = Required<Selection>;

export class SelectionError extends Error {
  constructor(public readonly status: 400 | 422 | 503, message: string) {
    super(message);
    this.name = "SelectionError";
  }
}

export function parseSelection(value: unknown): Selection[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_ITEMS) {
    throw new SelectionError(400, `Select between 1 and ${MAX_ITEMS} extensions.`);
  }
  const seen = new Set<string>();
  return value.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new SelectionError(400, "Each selection must include an extension identifier.");
    }
    const { extension_id, version, registry } = row as Record<string, unknown>;
    if (typeof extension_id !== "string" || extension_id.length > 2048) {
      throw new SelectionError(400, "Invalid extension identifier.");
    }
    let id: string;
    try {
      id = normalizeMarketplaceId(extension_id).toLowerCase();
    } catch {
      throw new SelectionError(400, "Use a publisher.extension identifier or a supported registry URL.");
    }
    if (seen.has(id)) throw new SelectionError(400, "Select each extension only once.");
    seen.add(id);
    const selection: Selection = { extension_id: id };
    if (version !== undefined) {
      if (typeof version !== "string" || !isConcreteVersion(version.trim())) {
        throw new SelectionError(400, "Select an exact extension version.");
      }
      selection.version = version.trim();
    }
    const urlRegistry = marketplaceUrlRegistry(extension_id);
    if (registry !== undefined && (registry !== "vs-marketplace" && registry !== "openvsx" || urlRegistry && registry !== urlRegistry)) {
      throw new SelectionError(400, "Invalid or conflicting extension registry.");
    }
    const source = registry ?? urlRegistry;
    if (source) selection.registry = source;
    return selection;
  });
}

async function resolveItem({ extension_id, registry, version }: Selection): Promise<ResolvedItem> {
  const unavailable = new SelectionError(503, `Could not verify ${extension_id}. Try again later.`);
  let source = registry ?? "vs-marketplace";
  let item;
  try {
    item = await resolveMarketplaceSource(extension_id, source);
    if (!item && !registry) {
      source = "openvsx";
      item = await resolveMarketplaceSource(extension_id, source, version);
    } else if (item && version && item.version !== version) {
      item = await resolveMarketplaceSource(extension_id, source, version);
    }
  } catch {
    throw unavailable;
  }
  if (!item) throw new SelectionError(422, `The requested release of ${extension_id} was not found.`);
  if (deepScanSupportError(item)) throw new SelectionError(422, `Deep Scan does not support ${extension_id}.`);
  if (item.scan_supported !== true || typeof item.version !== "string" || !isConcreteVersion(item.version)) throw unavailable;
  return { extension_id: item.extension_id, version: item.version, registry: source };
}

export function resolveSelection(items: Selection[]): Promise<ResolvedItem[]> {
  return Promise.all(items.map(resolveItem));
}
