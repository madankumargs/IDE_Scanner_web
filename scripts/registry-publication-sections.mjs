import { compactRegistryPublicationHeader } from "../lib/registryPublicationHeader.mjs";
import { buildExtensionMetadataSections } from "../lib/publicRegistryExtensionMetadata.mjs";

export const BASE_REGISTRY_SECTION_KEYS = ["metrics", "feed", "inventory", "history", "catalog", "benchmark"];

/**
 * Shared writer/verifier section plan. New imports always use the latest
 * format. Historical formats must be requested explicitly by the verifier.
 */
export function registryPublicationSections(snapshot, format = "metadata") {
  const base = BASE_REGISTRY_SECTION_KEYS.map(section => [section, snapshot[section]]);
  if (format === "legacy") return base;
  const header = compactRegistryPublicationHeader(snapshot.inventory.publication);
  if (!header) throw new Error("Public registry snapshot has an invalid compact publication attestation.");
  const sections = [["publication", header], ...base];
  if (format === "header") return sections;
  if (format !== "metadata") throw new Error("Unknown registry publication format.");
  return [...sections, ...buildExtensionMetadataSections(snapshot)];
}
