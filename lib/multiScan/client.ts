export const MULTI_SCAN_MAX_ITEMS = 5;

export type BasketItem = {
  extension_id: string;
  version?: string;
  registry?: "vs-marketplace" | "openvsx";
};

export function basketStorageKey(userId: string) {
  return `guardrails:multi-scan:basket:${userId}`;
}

export function addBasketItem(current: BasketItem[], item: BasketItem) {
  const key = item.extension_id.trim().toLowerCase();
  const existing = current.findIndex(row => row.extension_id.trim().toLowerCase() === key);
  if (existing >= 0) {
    return { items: current.map((row, index) => index === existing ? item : row), error: "" };
  }
  if (current.length >= MULTI_SCAN_MAX_ITEMS) return { items: current, error: "A batch can include up to five extensions." };
  return { items: [...current, item], error: "" };
}

export function resetAtLabel(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "midnight UTC";
  return `${new Intl.DateTimeFormat("en", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(date)} UTC`;
}
