import { compactRegistryPublicationHeader } from "../lib/registryPublicationHeader.mjs";
import { buildExtensionMetadataSections } from "../lib/publicRegistryExtensionMetadata.mjs";
import { buildSeoPublicationSections } from "./build-seo-publication.mjs";

export const BASE_REGISTRY_SECTION_KEYS = ["metrics", "feed", "inventory", "history", "catalog", "benchmark"];

/**
 * Shared writer/verifier section plan. New imports always use the latest
 * format. Historical formats must be requested explicitly by the verifier.
 */
export function registryPublicationSections(snapshot, format = "seo") {
  const base = BASE_REGISTRY_SECTION_KEYS.map(section => [section, snapshot[section]]);
  if (format === "legacy") return base;
  const header = compactRegistryPublicationHeader(snapshot.inventory.publication);
  if (!header) throw new Error("Public registry snapshot has an invalid compact publication attestation.");
  const sections = [["publication", header], ...base];
  if (format === "header") return sections;
  const metadata = [...sections, ...buildExtensionMetadataSections(snapshot)];
  if (format === "metadata") return metadata;
  if (format !== "seo") throw new Error("Unknown registry publication format.");
  return [...metadata, ...buildSeoPublicationSections(snapshot)];
}
