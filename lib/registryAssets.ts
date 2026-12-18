import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { PublicRegistryProduct, PublicRegistrySnapshot } from "./publicRegistrySnapshot";
import { hasAccuracyGateAttestation } from "./publicationHealth";

export function registryAssets() {
  try {
    return (getCloudflareContext().env as {ASSETS?:{fetch(request:Request): Promise<Response>}}).ASSETS ?? null;
  } catch {
    return null;
  }
}

type Assets = NonNullable<ReturnType<typeof registryAssets>>;
type Publication = NonNullable<PublicRegistrySnapshot["inventory"]["publication"]> & { release_id?: string };
type Envelope = { publication: Publication; digest: string; product: PublicRegistryProduct };

async function readAsset<T>(assets: Assets, key: string): Promise<T | null> {
  try {
    const res = await assets.fetch(new Request("https://abscissa.dev/_registry/"+key+".json"));
    if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) return null;
    return await res.json() as T;
  } catch {
    return null;
  }
}

export async function registryIndex(assets: Assets) {
  const value = await readAsset<PublicRegistrySnapshot>(assets,"index");
  return value?.schema_version === 1 && hasAccuracyGateAttestation(value.inventory?.publication) ? value : null;
}

export async function registryProductAsset(assets: Assets, raw: string, view: "summary" | "product", activeId?:string) {
  const key=raw.toLowerCase();
  if (!/^[a-z0-9_-]+[.][a-z0-9_.-]+$/.test(key)) return null;
  const entry=await readAsset<Envelope>(assets,view+"/"+key);
  if(!entry?.publication?.release_id || !hasAccuracyGateAttestation(entry.publication) ||
    entry.product?.extension?.id?.toLowerCase()!==key || !Array.isArray(entry.product.scans) ||
    !Array.isArray(entry.product.versions)) return null;
  if (activeId && (!/^[0-9a-f]{16}$/.test(entry.digest) || !activeId.endsWith("-"+entry.digest))) return null;
  return entry.product;
}
