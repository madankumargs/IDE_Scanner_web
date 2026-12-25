import { isConcreteVersion } from "../marketplaceVersion";
import { addBasketItem, basketStorageKey, MULTI_SCAN_MAX_ITEMS, type BasketItem } from "./client";

const keys = ["addId", "addVersion", "addRegistry"] as const;
type PendingItem = Required<BasketItem>;

function pendingItem(value: unknown): PendingItem | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { extension_id, version, registry } = value as Record<string, unknown>;
  if (typeof extension_id !== "string" || !/^[\w-]{1,128}\.[\w.-]{1,128}$/.test(extension_id) ||
      typeof version !== "string" || !isConcreteVersion(version) ||
      (registry !== "vs-marketplace" && registry !== "openvsx")) return null;
  return { extension_id, version, registry };
}

export function makePendingSelectionDestination(item: BasketItem): string {
  const selection = pendingItem(item);
  if (!selection) throw new Error("An exact extension, version and registry are required.");
  const params = new URLSearchParams({ addId: selection.extension_id, addVersion: selection.version, addRegistry: selection.registry });
  return `/workspace/multi-scanning?${params}`;
}

export function readPendingSelection(params: URLSearchParams):
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "selection"; item: PendingItem } {
  if (!keys.some(key => params.has(key))) return { kind: "none" };
  if (keys.some(key => params.getAll(key).length !== 1)) return { kind: "invalid" };
  const item = pendingItem({ extension_id: params.get("addId"), version: params.get("addVersion"), registry: params.get("addRegistry") });
  return item ? { kind: "selection", item } : { kind: "invalid" };
}

export function clearPendingSelection(url: URL): void {
  for (const key of keys) url.searchParams.delete(key);
}

export function restorePendingSelection(current: BasketItem[], item: PendingItem) {
  const previous = current.find(row => row.extension_id.trim().toLowerCase() === item.extension_id.toLowerCase());
  const result = addBasketItem(current, item);
  return { ...result, previous, outcome: result.error ? "full" as const : previous ? "replaced" as const : "added" as const };
}

function releaseLabel(item: BasketItem) {
  const registry = item.registry === "openvsx" ? "Open VSX" : item.registry === "vs-marketplace" ? "VS Marketplace" : "";
  return `${item.extension_id} ${item.version || "latest (resolved on submission)"}${registry ? ` (${registry})` : ""}`;
}

export function pendingSelectionFeedback(item: PendingItem, result: ReturnType<typeof restorePendingSelection>) {
  const requested = releaseLabel(item);
  if (result.outcome === "full") return `${requested} was not added because your basket already contains five extensions. Remove one and add this release again.`;
  if (result.outcome === "replaced" && result.previous) {
    return `Replaced ${releaseLabel(result.previous)} with ${requested}. Review your basket before starting a batch.`;
  }
  return `${requested} added to your basket. Review your basket before starting a batch.`;
}

export function readStoredBasket(storage: Pick<Storage, "getItem">, userId: string): BasketItem[] {
  const raw = storage.getItem(basketStorageKey(userId));
  if (raw === null) return [];
  return validateStoredBasket(JSON.parse(raw) as unknown);
}

function validateStoredBasket(value: unknown): BasketItem[] {
  if (!Array.isArray(value) || value.length > MULTI_SCAN_MAX_ITEMS || value.some(row => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return true;
    // Older baskets may contain a pasted registry URL or VS Code URI.
    return typeof row.extension_id !== "string" || !row.extension_id.trim() || row.extension_id.length > 2048 ||
      (row.version !== undefined && (typeof row.version !== "string" || !isConcreteVersion(row.version))) ||
      (row.registry !== undefined && row.registry !== "vs-marketplace" && row.registry !== "openvsx");
  }) || new Set(value.map(row => row.extension_id.trim().toLowerCase())).size !== value.length) throw new Error("The saved basket could not be read.");
  return value as BasketItem[];
}

// All workspace writes use the same lock and read the latest persisted basket.
export async function updateStoredBasket<T extends { items: BasketItem[] }>(userId: string, update: (current: BasketItem[]) => T): Promise<T> {
  const apply = () => {
    const current = readStoredBasket(localStorage, userId);
    const result = update(current);
    validateStoredBasket(result.items);
    if (JSON.stringify(current) !== JSON.stringify(result.items)) {
      localStorage.setItem(basketStorageKey(userId), JSON.stringify(result.items));
    }
    return result;
  };
  if (typeof navigator !== "undefined" && navigator.locks) return navigator.locks.request(basketStorageKey(userId), apply);
  throw new Error("This browser cannot safely update the saved basket.");
}
