// Public, immutable catalog projection. The publication pointer is flipped only
// after every row and its manifest have been staged.
export const catalogSchema = [
  `CREATE TABLE IF NOT EXISTS registry_catalog_manifest (
    publication_id TEXT PRIMARY KEY, inventory_count INTEGER NOT NULL,
    history_count INTEGER NOT NULL, header TEXT NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS registry_catalog_rows (
    publication_id TEXT NOT NULL, view TEXT NOT NULL, scan_id TEXT NOT NULL,
    extension_key TEXT NOT NULL, version TEXT NOT NULL, name_key TEXT NOT NULL,
    search_key TEXT NOT NULL, severity TEXT NOT NULL, severity_rank INTEGER NOT NULL,
    decision TEXT NOT NULL, public_outcome TEXT NOT NULL, scanned_at TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL, payload TEXT NOT NULL,
    PRIMARY KEY (publication_id, view, scan_id)
  );`,
  `CREATE TABLE IF NOT EXISTS registry_catalog_grams (
    publication_id TEXT NOT NULL, gram TEXT NOT NULL, scan_id TEXT NOT NULL,
    PRIMARY KEY (publication_id, gram, scan_id)
  ) WITHOUT ROWID;`,
  ...[
    ["recent", "scanned_at DESC, extension_key, version, scan_id"],
    ["name", "name_key, scanned_at DESC, extension_key, version, scan_id"],
    ["severity", "severity_rank DESC, scanned_at DESC, extension_key, version, scan_id"],
    ["filter", "severity, decision, scanned_at DESC"],
    ["extension", "extension_key, scanned_at DESC, version, scan_id"],
  ].map(([name, columns]) => `CREATE INDEX IF NOT EXISTS registry_catalog_${name}_idx
    ON registry_catalog_rows (publication_id, view, ${columns});`),
];

const rank = { critical: 5, high: 4, medium: 3, low: 2, info: 1 };
const key = value => String(value || "").toLowerCase();
const quote = value => `'${String(value).replaceAll("'", "''")}'`;

export function catalogIndexRows(snapshot) {
  const inventory = snapshot.inventory;
  const history = snapshot.history;
  if (!Array.isArray(inventory?.items) || !Array.isArray(history)
    || inventory.totals?.releases !== inventory.items.length
    || history.length !== (inventory.publication?.history_count ?? inventory.items.length)) {
    throw Error("Incomplete public catalog.");
  }
  const valid = row => row && typeof row.scan_id === "string" && row.scan_id
    && typeof row.extension_id === "string" && row.extension_id
    && typeof row.version === "string" && typeof row.display_name === "string"
    && typeof row.publisher === "string" && typeof row.scanned_at === "string"
    && typeof row.severity === "string" && typeof row.public_outcome === "string"
    && ["allow", "review", "block", "incomplete"].includes(row.decision)
    && /^[a-f0-9]{64}$/i.test(row.artifact_sha256 || "");
  for (const rows of [inventory.items, history]) {
    if (rows.some(row => !valid(row)) || new Set(rows.map(row => row.scan_id)).size !== rows.length)
      throw Error("Invalid or duplicate public catalog identity.");
  }
  const historyById = new Map(history.map(row => [row.scan_id, row]));
  for (const row of inventory.items) {
    const other = historyById.get(row.scan_id);
    if (!other || key(other.extension_id) !== key(row.extension_id) || other.version !== row.version
      || key(other.artifact_sha256) !== key(row.artifact_sha256)
      || (other.registry ?? null) !== (row.registry ?? null)
      || (other.target_platform ?? null) !== (row.target_platform ?? null)) {
      throw Error("Mismatched public catalog artifact.");
    }
  }
  return { inventory: inventory.items, history };
}

export function catalogIndexStatements(snapshot, publicationId) {
  const rows = catalogIndexRows(snapshot);
  const { items: _items, ...header } = snapshot.inventory;
  header.totals = { ...header.totals,
    complete: rows.inventory.filter(r => r.public_outcome !== "incomplete").length,
    allowed: rows.inventory.filter(r => r.decision === "allow").length,
    expected: rows.inventory.filter(r => r.public_outcome === "expected_capability").length,
    investigate: rows.inventory.filter(r => r.public_outcome === "investigate").length,
    review: rows.inventory.filter(r => r.decision === "review").length,
    blocked: rows.inventory.filter(r => r.decision === "block").length };
  const statements = [...catalogSchema];
  for (const view of ["inventory", "history"]) for (const row of rows[view]) {
    const severity = key(row.severity);
    const values = [publicationId, view, row.scan_id, key(row.extension_id), row.version,
      key(row.display_name), key(`${row.display_name} ${row.extension_id} ${row.publisher}`),
      severity, rank[severity] || 0, row.decision, row.public_outcome, row.scanned_at,
      key(row.artifact_sha256), JSON.stringify(row)];
    statements.push(`INSERT INTO registry_catalog_rows VALUES (${values.map(v => typeof v === "number" ? v : quote(v)).join(",")});`);
  }
  for (const row of rows.history) {
    const search = key(`${row.display_name} ${row.extension_id} ${row.publisher}`);
    const chars = Array.from(search);
    const grams = [...new Set(Array.from({ length: Math.max(0, chars.length - 2) }, (_, i) => chars.slice(i, i + 3).join("")))];
    if (grams.length) statements.push(`INSERT INTO registry_catalog_grams
      SELECT ${quote(publicationId)}, value, ${quote(row.scan_id)} FROM json_each(${quote(JSON.stringify(grams))});`);
  }
  // A manifest is the completion marker, written after all rows and postings.
  statements.push(`INSERT INTO registry_catalog_manifest VALUES (${quote(publicationId)}, ${rows.inventory.length}, ${rows.history.length}, ${quote(JSON.stringify(header))});`);
  return statements;
}
