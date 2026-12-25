import { isConcreteVersion } from "./marketplaceVersion";

export const MAX_PUBLIC_LINES = 30;
export const MAX_PUBLIC_LOOKUPS = 8;
export type PublicListEntry = { line: number; extension: string; version: string; error?: string };

/** Keep line numbers and duplicates so the client can match each result to its input. */
export function parsePublicExtensionList(text: string): PublicListEntry[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  // A final newline terminates the preceding line.
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > MAX_PUBLIC_LINES) throw new RangeError("Enter at most 30 lines.");
  return lines.flatMap((raw, index) => {
    const value = raw.trim();
    if (!value) return [];
    const parts = value.split("@");
    const extension = parts[0] || "";
    const version = parts[1] || "";
    const valid = parts.length === 2 && extension.length <= 200 &&
      /^[A-Za-z0-9][A-Za-z0-9_-]*\.[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(extension) &&
      version.length <= 64 && isConcreteVersion(version);
    return [{ line: index + 1, extension, version, ...(!valid ? { error: "Use publisher.name@version with a concrete version." } : {}) }];
  });
}

/** Bound outstanding work while preserving input order. */
export async function mapPublicLookups<T, R>(items: readonly T[], lookup: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(MAX_PUBLIC_LOOKUPS, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await lookup(items[index]);
    }
  }));
  return results;
}
