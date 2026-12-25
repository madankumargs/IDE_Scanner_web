import { extensionMetadataSection, MAX_EXTENSION_METADATA_CHUNKS, REGISTRY_METADATA_CHUNK_CHARS, REGISTRY_EXTENSION_METADATA_INDEX, parseExtensionMetadata, projectLegacyExtensionMetadata, validateExtensionMetadataIndex } from "./publicRegistryExtensionMetadata.mjs";
import { compactRegistryPublicationHeader, MAX_REGISTRY_PUBLICATION_HEADER_BYTES } from "./registryPublicationHeader.mjs";
import { gateTargetPlatform, parseGateRelationshipReview, projectGateRelationshipReview } from "./gateRelationshipReview.mjs";
import { reportVerdict } from "./reportVerdict";
import { GateReadBudget, SINGLE_GATE_BUDGET, BULK_GATE_BUDGET } from "./gateReadBudget";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { unstable_cache } from "next/cache";

type RegistryChunk = { payload: string };
type ActiveRegistryChunk = { payload?: string | null; active_publication_id?: string | null };
type ActiveChunkRead = { active: boolean; payload: string | null };
type RegistryCatalogEntry = Record<string, unknown>;
type RegistryCatalogPayload = RegistryCatalogEntry[] | { catalog?: RegistryCatalogEntry[] };

export function registryDb(): D1Database | null {
  try {
    return getCloudflareContext().env.ABSCISSA_REGISTRY || null;
  } catch {
    return null;
  }
}

async function readChunks(
  query: string,
  value: string,
): Promise<string | null> {
  const db = registryDb();
  if (!db) return null;
  try {
    const result = await db
      .prepare(query)
      .bind(value)
      .all<RegistryChunk>();
    if (!result.results.length) return null;
    return result.results.map((row) => row.payload).join("");
  } catch {
    return null;
  }
}

const ACTIVE_SECTION_QUERY = `
  SELECT c.payload, s.publication_id AS active_publication_id
  FROM registry_publication_state s
  LEFT JOIN registry_section_chunks_v2 c
    ON c.publication_id = s.publication_id AND c.section = ?
  WHERE s.state_key = 'active'
  ORDER BY c.chunk_index
`;

const ACTIVE_PRODUCT_QUERY = `
  SELECT c.payload, s.publication_id AS active_publication_id
  FROM registry_publication_state s
  LEFT JOIN registry_product_chunks_v2 c
    ON c.publication_id = s.publication_id AND c.extension_id = ?
  WHERE s.state_key = 'active'
  ORDER BY c.chunk_index
`;

// Registry chunks are immutable between publication imports. Persisting the
// assembled read in OpenNext's incremental cache avoids reparsing the entire
// catalog on every public page request.
const readActiveChunksCached = unstable_cache(
  async (query: string, value: string): Promise<ActiveChunkRead> => {
    const db = registryDb();
    if (!db) return { active: false, payload: null };
    try {
      const result = await db.prepare(query).bind(value).all<ActiveRegistryChunk>();
      const active = result.results.some((row) => Boolean(row.active_publication_id));
      return {
        active,
        payload: active
          ? result.results.map((row) => row.payload || "").join("") || null
          : null,
      };
    } catch {
      return { active: false, payload: null };
    }
  },
  ["cloudflare-registry-active-chunks-v1"],
  { revalidate: 300, tags: ["registry-catalog"] },
);

const readChunksCached = unstable_cache(
  async (query: string, value: string) => readChunks(query, value),
  ["cloudflare-registry-chunks-v2"],
  { revalidate: 300, tags: ["registry-catalog"] },
);

export async function getCloudflareRegistrySection<T>(
  section: string,
): Promise<T | null> {
  const active = await readActiveChunksCached(ACTIVE_SECTION_QUERY, section);
  const payload = active.active
    ? active.payload
    : await readChunksCached("SELECT payload FROM registry_section_chunks WHERE section = ? ORDER BY chunk_index", section);
  if (!payload) return null;
  try {
    return JSON.parse(payload) as T;
  } catch {
    return null;
  }
}

export async function getCloudflareRegistryProduct<T>(
  extensionId: string,
): Promise<T | null> {
  // The public snapshot uses normalized product keys. Equality uses the existing
  // (publication_id, extension_id, chunk_index) index, including on misses.
  const key=extensionId.toLowerCase();
  let active = await readActiveChunksCached(ACTIVE_PRODUCT_QUERY, key);
  if(active.active && !active.payload && key!==extensionId) active=await readActiveChunksCached(ACTIVE_PRODUCT_QUERY,extensionId);
  const payload = active.active
    ? active.payload
    : await readChunksCached("SELECT payload FROM registry_product_chunks WHERE extension_id = ? ORDER BY chunk_index", extensionId)
      || (key!==extensionId ? await readChunksCached("SELECT payload FROM registry_product_chunks WHERE extension_id = ? ORDER BY chunk_index", key) : null);
  if (!payload) return null;
  try {
    return JSON.parse(payload) as T;
  } catch {
    return null;
  }
}

type RegistryPublicationHeaderRow = {
  active_publication_id: string;
  attestation_chunk_index: number | null;
  attestation_payload: string | null;
};

const ACTIVE_ATTESTATION_QUERY = `
  SELECT s.publication_id AS active_publication_id,
         p.chunk_index AS attestation_chunk_index, p.payload AS attestation_payload
  FROM registry_publication_state s
  LEFT JOIN registry_section_chunks_v2 p
    ON p.publication_id = s.publication_id AND p.section = 'publication'
  WHERE s.state_key = 'active'
  ORDER BY p.chunk_index
  LIMIT 2
`;

// Unlike active-state cache keys, these are immutable generation IDs. A
// concurrent pointer switch can make an old shard unavailable, but cannot
// substitute a new shard under the old attestation.
const readGenerationChunksCached = unstable_cache(
  async (generation: string, kind: "section" | "product", key: string): Promise<string | null> => {
    const db = registryDb();
    if (!db) return null;
    const query = kind === "section"
      ? "SELECT payload FROM registry_section_chunks_v2 WHERE publication_id=? AND section=? ORDER BY chunk_index"
      : "SELECT payload FROM registry_product_chunks_v2 WHERE publication_id=? AND extension_id=? ORDER BY chunk_index";
    try {
      const result = await db.prepare(query).bind(generation, key).all<RegistryChunk>();
      return result.results.length ? result.results.map(row => row.payload).join("") : null;
    } catch {
      return null;
    }
  },
  ["cloudflare-registry-generation-chunks-v1"],
  { revalidate: 300, tags: ["registry-catalog"] },
);

function parsedRecord(payload: string | null): Record<string, unknown> | null {
  if (!payload) return null;
  try {
    const value: unknown = JSON.parse(payload);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

type RegistryProductProof<T> = {
  source: "active" | "legacy" | "unavailable";
  product: T | null;
};

type PublicationCheck = (publication: Record<string, unknown> | null) => boolean;

function legacyPublication(payload: string | null) {
  const publication = parsedRecord(payload)?.publication;
  return publication && typeof publication === "object" && !Array.isArray(publication)
    ? publication as Record<string, unknown>
    : null;
}

async function readLegacyProductProof<T>(extensionId: string, isAttested: PublicationCheck): Promise<RegistryProductProof<T>> {
  const inventory = await readChunksCached("SELECT payload FROM registry_section_chunks WHERE section=? ORDER BY chunk_index", "inventory");
  if (!isAttested(legacyPublication(inventory))) return { source: "legacy", product: null };
  const query = "SELECT payload FROM registry_product_chunks WHERE extension_id=? ORDER BY chunk_index";
  const key = extensionId.toLowerCase();
  const payload = await readChunksCached(query, key)
    || (key !== extensionId ? await readChunksCached(query, extensionId) : null);
  return { source: "legacy", product: parsedRecord(payload) as T | null };
}

/**
 * Exact public product lookup. Prefer the bounded generation header, not the
 * full inventory. Deployments made before that section existed can still use
 * their own inventory, but an invalid present header is not a legacy signal.
 */
export async function getCloudflareRegistryProductWithProof<T>(
  extensionId: string,
  isAttested: PublicationCheck,
): Promise<RegistryProductProof<T>> {
  const db = registryDb();
  if (!db) return { source: "unavailable", product: null };
  let rows: RegistryPublicationHeaderRow[];
  try {
    rows = (await db.prepare(ACTIVE_ATTESTATION_QUERY).all<RegistryPublicationHeaderRow>()).results;
  } catch (error) {
    // The original v1 schema had no generation pointer. Other D1 problems
    // are not proof that the active publication is absent.
    if (/no such table: (?:main\.)?registry_publication_state\b/i.test(String(error))) {
      return readLegacyProductProof(extensionId, isAttested);
    }
    return { source: "unavailable", product: null };
  }
  if (!rows.length) return readLegacyProductProof(extensionId, isAttested);
  const generation = rows[0]?.active_publication_id;
  const denied: RegistryProductProof<T> = { source: "active", product: null };
  if (!generation || rows.length !== 1) return denied;
  const row = rows[0];
  let publication: Record<string, unknown> | null;
  if (row.attestation_chunk_index === null && row.attestation_payload === null) {
    // Existing v2 generation without the new header: read its own immutable
    // inventory, not the current pointer a second time.
    publication = legacyPublication(await readGenerationChunksCached(generation, "section", "inventory"));
  } else {
    const data = row.attestation_payload;
    if (row.attestation_chunk_index !== 0 || typeof data !== "string"
      || data.length > MAX_REGISTRY_PUBLICATION_HEADER_BYTES
      || new TextEncoder().encode(data).length > MAX_REGISTRY_PUBLICATION_HEADER_BYTES) return denied;
    publication = compactRegistryPublicationHeader(parsedRecord(data));
  }
  if (!isAttested(publication)) return denied;
  const key = extensionId.toLowerCase();
  const payload = await readGenerationChunksCached(generation, "product", key)
    || (key !== extensionId ? await readGenerationChunksCached(generation, "product", extensionId) : null);
  return { source: "active", product: parsedRecord(payload) as T | null };
}

type RegistryMetadataHeaderRow = RegistryPublicationHeaderRow & {
  metadata_chunk_index: number | null;
  metadata_payload: string | null;
};
const ACTIVE_METADATA_QUERY = `
  SELECT s.publication_id AS active_publication_id,
    p.chunk_index AS attestation_chunk_index,
    CASE WHEN length(p.payload)<=${MAX_REGISTRY_PUBLICATION_HEADER_BYTES} THEN p.payload ELSE NULL END AS attestation_payload,
    m.chunk_index AS metadata_chunk_index,
    CASE WHEN length(m.payload)<=${MAX_REGISTRY_PUBLICATION_HEADER_BYTES} THEN m.payload ELSE NULL END AS metadata_payload
  FROM registry_publication_state s
  LEFT JOIN registry_section_chunks_v2 p
    ON p.publication_id = s.publication_id AND p.section = 'publication'
  LEFT JOIN registry_section_chunks_v2 m
    ON m.publication_id = s.publication_id AND m.section = '${REGISTRY_EXTENSION_METADATA_INDEX}'
  WHERE s.state_key = 'active'
  ORDER BY p.chunk_index, m.chunk_index
  LIMIT 2
`;
type ExtensionMetadataProof<T> = {
  source: "metadata" | "legacy" | "unavailable" | "denied";
  metadata: T | null;
};
type MetadataChunkRead = { status: "present" | "missing" | "failed"; payload: string | null };
const readExtensionMetadataCached = unstable_cache(
  async (generation: string, section: string): Promise<MetadataChunkRead> => {
    const db = registryDb();
    if (!db) return { status: "failed", payload: null };
    try {
      const result = await db.prepare(`
        SELECT chunk_index, CASE WHEN length(payload)<=${REGISTRY_METADATA_CHUNK_CHARS} THEN payload ELSE NULL END AS payload
        FROM registry_section_chunks_v2 WHERE publication_id=? AND section=?
        ORDER BY chunk_index LIMIT ${MAX_EXTENSION_METADATA_CHUNKS + 1}
      `).bind(generation, section).all<RegistryChunk & { chunk_index: number }>();
      const rows = result.results;
      if (!rows.length) return { status: "missing", payload: null };
      if (rows.length > MAX_EXTENSION_METADATA_CHUNKS || rows.some((row, index) =>
        row.chunk_index !== index || typeof row.payload !== "string")) return { status: "failed", payload: null };
      return { status: "present", payload: rows.map(row => row.payload).join("") };
    } catch {
      return { status: "failed", payload: null };
    }
  },
  ["cloudflare-registry-extension-metadata-v1"],
  { revalidate: 300, tags: ["registry-catalog"] },
);

function boundedHeader(chunk: number | null, payload: string | null) {
  return chunk === 0 && typeof payload === "string" && payload.length <= MAX_REGISTRY_PUBLICATION_HEADER_BYTES
    && new TextEncoder().encode(payload).length <= MAX_REGISTRY_PUBLICATION_HEADER_BYTES ? parsedRecord(payload) : null;
}

async function readLegacyGenerationExtensionMetadata<T>(
  generation: string, extensionId: string, isAttested: PublicationCheck,
  header?: Record<string, unknown> | null,
): Promise<ExtensionMetadataProof<T>> {
  const denied: ExtensionMetadataProof<T> = { source: "denied", metadata: null };
  const [catalogPayload, inventoryPayload] = await Promise.all([
    readGenerationChunksCached(generation, "section", "catalog"),
    readGenerationChunksCached(generation, "section", "inventory"),
  ]);
  const inventory = parsedRecord(inventoryPayload);
  const publication = inventory?.publication;
  const attestation = publication && typeof publication === "object" && !Array.isArray(publication)
    ? publication as Record<string, unknown> : null;
  if (!inventory || !isAttested(attestation)) return denied;
  // A valid older header is bound to its own inventory just like a new
  // metadata index. Never combine independent active-pointer cache reads.
  if (header && JSON.stringify(compactRegistryPublicationHeader(attestation)) !== JSON.stringify(header)) return denied;
  try {
    const metadata = projectLegacyExtensionMetadata(catalogPayload ? JSON.parse(catalogPayload) : null, inventory, extensionId);
    return { source: "metadata", metadata: metadata as T | null };
  } catch {
    return denied;
  }
}

/** Bounded public metadata-only lookup for the ISR release summary. */
export async function getCloudflareRegistryExtensionMetadata<T>(
  extensionId: string,
  isAttested: PublicationCheck,
): Promise<ExtensionMetadataProof<T>> {
  const db = registryDb();
  const legacy: ExtensionMetadataProof<T> = { source: "legacy", metadata: null };
  const unavailable: ExtensionMetadataProof<T> = { source: "unavailable", metadata: null };
  const denied: ExtensionMetadataProof<T> = { source: "denied", metadata: null };
  if (!db) return unavailable;
  let rows: RegistryMetadataHeaderRow[];
  try {
    rows = (await db.prepare(ACTIVE_METADATA_QUERY).all<RegistryMetadataHeaderRow>()).results;
  } catch (error) {
    if (/no such table: (?:main\.)?registry_publication_state\b/i.test(String(error))) return legacy;
    return unavailable;
  }
  if (!rows.length) return legacy;
  const row = rows[0];
  if (rows.length !== 1 || !row.active_publication_id) return denied;
  const headerAbsent = row.attestation_chunk_index === null && row.attestation_payload === null;
  const markerAbsent = row.metadata_chunk_index === null && row.metadata_payload === null;
  if (headerAbsent && markerAbsent) return readLegacyGenerationExtensionMetadata(row.active_publication_id, extensionId, isAttested);
  const publication = compactRegistryPublicationHeader(boundedHeader(row.attestation_chunk_index, row.attestation_payload));
  if (!isAttested(publication)) return denied;
  if (markerAbsent) return readLegacyGenerationExtensionMetadata(row.active_publication_id, extensionId, isAttested, publication);
  if (!validateExtensionMetadataIndex(boundedHeader(row.metadata_chunk_index, row.metadata_payload))) return denied;
  if (!/^[a-z0-9_-]+[.][a-z0-9_.-]+$/.test(extensionId.toLowerCase())) return denied;
  const shard = await readExtensionMetadataCached(row.active_publication_id, extensionMetadataSection(extensionId));
  if (shard.status === "missing") {
    // A genuinely unpublished ID may use live metadata; a cleaned-up old
    // generation after a pointer switch is not evidence of "not scanned."
    if ((await getCloudflareRegistryPublication())?.id !== row.active_publication_id) return denied;
    return { source: "metadata", metadata: null };
  }
  if (shard.status !== "present") return denied;
  const metadata = parseExtensionMetadata(parsedRecord(shard.payload), extensionId);
  return metadata ? { source: "metadata", metadata: metadata as T } : denied;
}

// Gate payloads have a strict aggregate byte and row budget, rather than
// the image/rendering reader's character-based chunk allowance. Compatibility
// inventory and full product share the same single-request budget.
const MAX_GATE_COMPAT_CHUNKS = 32;
const MAX_GATE_COMPACT_CHUNKS = 2;
const MAX_GATE_COMPACT_BYTES = 128_000;
const MAX_GATE_COMPAT_BYTES = 2_560_000;
const ACTIVE_GATE_METADATA_QUERY = ACTIVE_METADATA_QUERY
  .replace("s.publication_id AS active_publication_id", "CASE WHEN length(CAST(s.publication_id AS BLOB))<=128 THEN s.publication_id ELSE NULL END AS active_publication_id")
  .replaceAll("length(p.payload)", "length(CAST(p.payload AS BLOB))")
  .replaceAll("length(m.payload)", "length(CAST(m.payload AS BLOB))");

type GatePayloadRead = { status: "present" | "missing" | "failed"; payload: string | null };
type GatePayloadRow = { chunk_index: number; payload_bytes: number; total_bytes: number; chunk_count: number; payload: string | null };
type GateMetadata = { items: Array<Record<string, unknown>> };
export type CloudflareGateReadSession = {
  generation: string;
  budget: GateReadBudget;
  allowCompatibilityReads: boolean;
  legacyInventory: Record<string, unknown> | null;
};

/** Read only the pinned generation's bounded public metadata shard for history. */
export async function getCloudflareGateHistoryMetadata(extensionId: string, session: CloudflareGateReadSession): Promise<Array<Record<string, unknown>> | null> {
  const id = extensionId.toLowerCase();
  if (!/^[a-z0-9_-]+[.][a-z0-9_.-]+$/.test(id)) throw new Error("Invalid extension identity.");
  if (session.legacyInventory) {
    const metadata = projectLegacyExtensionMetadata(null, session.legacyInventory, id);
    if (!metadata) return [];
    if (!Array.isArray(metadata.items)) throw new Error("Public history unavailable.");
    return metadata.items;
  }
  const shard = await readGateGenerationPayload(session, "section", extensionMetadataSection(id), true);
  if (shard.status === "missing") return [];
  const metadata = shard.status === "present" ? parseExtensionMetadata(parsedRecord(shard.payload), id) : null;
  if (!metadata || !Array.isArray(metadata.items)) throw new Error("Public history unavailable.");
  return metadata.items;
}
type GateEvidenceProof =
  | { status: "found"; generation: string; item: Record<string, unknown> }
  | { status: "missing"; generation: string }
  | { status: "unavailable" };

async function readGateGenerationPayload(
  session: CloudflareGateReadSession, kind: "section" | "product", key: string, compact = false,
): Promise<GatePayloadRead> {
  const db = registryDb();
  if (!db) return { status: "failed", payload: null };
  const maxChunks = compact ? MAX_GATE_COMPACT_CHUNKS : MAX_GATE_COMPAT_CHUNKS;
  const reservation = session.budget.reserve(compact ? MAX_GATE_COMPACT_BYTES : MAX_GATE_COMPAT_BYTES, maxChunks + 1);
  const table = kind === "section" ? "registry_section_chunks_v2" : "registry_product_chunks_v2";
  const column = kind === "section" ? "section" : "extension_id";
  try {
    // SQL computes byte/count envelope from indexed metadata and returns
    // no payload at all when the cumulative result cannot fit the reservation.
    // A UTF-8 chunk can be substantially larger than its character count.
    const { results } = await db.prepare(`
      WITH bounded AS (
        SELECT chunk_index,length(CAST(payload AS BLOB)) AS payload_bytes
        FROM ${table} WHERE publication_id=? AND ${column}=?
        ORDER BY chunk_index LIMIT ${maxChunks + 1}
      ), envelope AS (
        SELECT COUNT(*) AS chunk_count,COALESCE(SUM(payload_bytes),0) AS total_bytes FROM bounded
      )
      SELECT b.chunk_index,b.payload_bytes,e.chunk_count,e.total_bytes,
        CASE WHEN e.chunk_count<=? AND e.total_bytes<=? AND b.payload_bytes<=?
          THEN c.payload ELSE NULL END AS payload
      FROM bounded b CROSS JOIN envelope e
      JOIN ${table} c ON c.publication_id=? AND c.${column}=? AND c.chunk_index=b.chunk_index
      ORDER BY b.chunk_index
    `).bind(session.generation, key, maxChunks, reservation.bytes, REGISTRY_METADATA_CHUNK_CHARS, session.generation, key).all<GatePayloadRow>();
    if (!results.length) {
      reservation.settle(0,0);
      return { status: "missing", payload: null };
    }
    const count=results[0].chunk_count,total=results[0].total_bytes;
    if (!Number.isSafeInteger(count)||count!==results.length||count>maxChunks||
      !Number.isSafeInteger(total)||total<1||total>reservation.bytes||
      results.some((row,index)=>row.chunk_index!==index||row.chunk_count!==count||row.total_bytes!==total||
        !Number.isSafeInteger(row.payload_bytes)||row.payload_bytes<1||row.payload_bytes>REGISTRY_METADATA_CHUNK_CHARS||
        typeof row.payload!=="string"||new TextEncoder().encode(row.payload).length!==row.payload_bytes)||
      results.reduce((sum,row)=>sum+row.payload_bytes,0)!==total) {
      return {status:"failed",payload:null};
    }
    reservation.settle(total,results.length);
    return {status:"present",payload:results.map(row=>row.payload).join("")};
  } catch { return { status: "failed", payload: null }; }
}

/** Pin the active attested generation once per request. No other generation is
 * consulted, even when the active pointer switches during an async read. */
export async function beginCloudflareGateRead(
  isAttested: PublicationCheck, allowCompatibilityReads=true, bulk=false,
  budget=new GateReadBudget(bulk?BULK_GATE_BUDGET:SINGLE_GATE_BUDGET),
): Promise<CloudflareGateReadSession | null> {
  const db=registryDb();
  if(!db)return null;
  try {
    const headerCap=4*MAX_REGISTRY_PUBLICATION_HEADER_BYTES+256;
    const reservation=budget.reserve(headerCap,2);
    if(reservation.bytes<headerCap)return null;
    const {results:rows}=await db.prepare(ACTIVE_GATE_METADATA_QUERY).all<RegistryMetadataHeaderRow>();
    const bytes=rows.reduce((sum,row)=>sum+new TextEncoder().encode(String(row.active_publication_id||"")+
      (row.attestation_payload||"")+(row.metadata_payload||"")).length,0);
    reservation.settle(bytes,rows.length);
    if(rows.length!==1||!rows[0].active_publication_id)return null;
    const row=rows[0], generation=row.active_publication_id;
    const headerAbsent=row.attestation_chunk_index===null&&row.attestation_payload===null;
    const indexAbsent=row.metadata_chunk_index===null&&row.metadata_payload===null;
    const header=headerAbsent?null:compactRegistryPublicationHeader(boundedHeader(row.attestation_chunk_index,row.attestation_payload));
    if(!headerAbsent&&!isAttested(header))return null;
    const session: CloudflareGateReadSession={generation,budget,allowCompatibilityReads,legacyInventory:null};
    if(indexAbsent){
      if(!allowCompatibilityReads)return null;
      const old=await readGateGenerationPayload(session,"section","inventory");
      const inventory=parsedRecord(old.payload);
      const legacyHeader=compactRegistryPublicationHeader(inventory?.publication);
      if(old.status!=="present"||!inventory||!Array.isArray(inventory.items)||!isAttested(legacyHeader)||
        (header&&JSON.stringify(header)!==JSON.stringify(legacyHeader)))return null;
      session.legacyInventory=inventory;
    }else if(!isAttested(header)||!validateExtensionMetadataIndex(boundedHeader(row.metadata_chunk_index,row.metadata_payload)))return null;
    return session;
  } catch { return null; }
}

/** Must be called after *all* notices/checks, not merely after the shard read. */
export async function cloudflareGateGenerationStillCurrent(session: CloudflareGateReadSession): Promise<boolean> {
  const db=registryDb();
  if(!db)return false;
  try{
    session.budget.charge(256,1);
    const row=await db.prepare(`
      SELECT CASE WHEN length(CAST(state.publication_id AS BLOB))<=128 THEN state.publication_id ELSE NULL END AS id
      FROM registry_publication_state state WHERE state.state_key='active' LIMIT 1
    `).first<{id:string}>();
    return row?.id===session.generation;
  }catch{return false;}
}

/** Exact gate identity in the pinned current D1 publication. Standalone
 * proof callers recheck the pointer; batch callers explicitly recheck once
 * after every notice lookup has completed. */
export async function getCloudflareRegistryGateEvidence(
  extensionId: string, version: string, isAttested: PublicationCheck, allowCompatibilityReads=true,
  pinned?: CloudflareGateReadSession,
): Promise<GateEvidenceProof> {
  const unavailable: GateEvidenceProof={status:"unavailable"};
  const session=pinned||await beginCloudflareGateRead(isAttested,allowCompatibilityReads);
  const id=extensionId.toLowerCase();
  if(!session||(pinned&&pinned.allowCompatibilityReads!==allowCompatibilityReads)||!/^[a-z0-9_-]+[.][a-z0-9_.-]+$/.test(id))return unavailable;
  try{
    let metadata:GateMetadata|null;
    if(session.legacyInventory){
      metadata=projectLegacyExtensionMetadata(null,session.legacyInventory,id) as GateMetadata|null;
    }else{
      const shard=await readGateGenerationPayload(session,"section",extensionMetadataSection(id),true);
      if(shard.status==="failed")return unavailable;
      metadata=shard.status==="missing"?null:parseExtensionMetadata(parsedRecord(shard.payload),id) as GateMetadata|null;
      if(shard.status==="present"&&!metadata)return unavailable;
    }
    const matches=(metadata?.items||[]).filter(item=>String(item.extension_id).toLowerCase()===id&&item.version===version);
    if(matches.length>1)return unavailable;
    if(!matches.length){
      return pinned||await cloudflareGateGenerationStillCurrent(session)
        ?{status:"missing",generation:session.generation}:unavailable;
    }
    const item=matches[0];
    if(session.allowCompatibilityReads&&item.decision==="allow"&&!parseGateRelationshipReview(item.gate_relationship_review)){
      const result=await readGateGenerationPayload(session,"product",id);
      const product=parsedRecord(result.payload);
      const productExtension=product?.extension&&typeof product.extension==="object"&&!Array.isArray(product.extension)?product.extension as Record<string,unknown>:null;
      const candidates=Array.isArray(product?.scans)?product.scans.filter(entry=>{
        const scan=entry?.scan;
        return entry?.version===version&&scan?.id===item.scan_id&&String(scan?.extension_id||"").toLowerCase()===id&&scan?.version===version&&
          scan?.artifact_sha256===item.artifact_sha256&&scan?.decision===item.decision;
      }):[];
      if(String(productExtension?.id||"").toLowerCase()===id&&candidates.length===1){
        const scan=candidates[0].scan as Record<string,unknown>,review=projectGateRelationshipReview(scan);
        const itemIdentity=item.artifact_identity&&typeof item.artifact_identity==="object"&&!Array.isArray(item.artifact_identity)?item.artifact_identity as Record<string,unknown>:{};
        const scanIdentity=scan.artifact_identity&&typeof scan.artifact_identity==="object"&&!Array.isArray(scan.artifact_identity)?scan.artifact_identity as Record<string,unknown>:{};
        const expectedPlatform=gateTargetPlatform(itemIdentity.target_platform),observedPlatform=gateTargetPlatform(scanIdentity.target_platform);
        if(review&&(!expectedPlatform||!observedPlatform||expectedPlatform===observedPlatform)&&reportVerdict(scan,id,version,item.registry).decision==="allow"){
          item.gate_relationship_review=review;
          if(!expectedPlatform&&observedPlatform)item.artifact_identity={...itemIdentity,target_platform:observedPlatform};
        }
      }
    }
    if(!pinned&&!await cloudflareGateGenerationStillCurrent(session))return unavailable;
    return {status:"found",generation:session.generation,item};
  }catch{return unavailable;}
}

export async function getCloudflareRegistryCatalogExtension<T>(
  extensionId: string,
): Promise<T | null> {
  const catalog = await getCloudflareRegistrySection<RegistryCatalogPayload>("catalog");
  return findCloudflareRegistryCatalogExtension<T>(catalog, extensionId);
}

export function findCloudflareRegistryCatalogExtension<T>(
  catalog: RegistryCatalogPayload | null,
  extensionId: string,
): T | null {
  const entries = Array.isArray(catalog) ? catalog : catalog?.catalog || [];
  const match = entries.find(
    (item) => String(item.id || "").toLowerCase() === extensionId.toLowerCase(),
  );
  return (match || null) as T | null;
}

export async function getCloudflareRegistrySnapshot<T extends Record<string, unknown>>(): Promise<T | null> {
  const sections = await Promise.all(
    ["metrics", "feed", "inventory", "history", "catalog", "benchmark"].map(async (section) => [
      section,
      await getCloudflareRegistrySection(section),
    ] as const),
  );
  if (sections.some(([, value]) => value == null)) return null;
  const values = Object.fromEntries(sections) as Record<string, unknown>;
  return { ...values, products: {} } as unknown as T;
}

export async function getCloudflareRegistryPublication(): Promise<{ id: string; generated_at: string } | null> {
  const db = registryDb();
  if (!db) return null;
  try {
    const row = await db
      .prepare(`
        SELECT state.publication_id AS id, publication.generated_at
        FROM registry_publication_state state
        JOIN registry_publications publication ON publication.id = state.publication_id
        WHERE state.state_key = 'active'
        LIMIT 1
      `)
      .first<{ id?: unknown; generated_at?: unknown }>();
    return row?.id
      ? { id: String(row.id), generated_at: String(row.generated_at || "") }
      : null;
  } catch {
    return null;
  }
}
