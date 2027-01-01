import type { CatalogParams } from './publicCatalogQuery';

// The same identity checks as projectPublicAssessment apply to the compact
// notice projection used for filtering and counts. Evidence stays immutable.
const notices = `WITH notice AS MATERIALIZED (
  SELECT json_extract(value,'$.scan_id') AS scan_id,
    json_extract(value,'$.extension_id') AS extension_id,
    json_extract(value,'$.version') AS version,
    json_extract(value,'$.artifact_sha256') AS artifact_sha256,
    json_extract(value,'$.state') AS state
  FROM json_each(?)
)`;
const status = `CASE WHEN n.scan_id IS NULL THEN 1
  WHEN n.extension_id IS NULL OR n.version IS NULL OR lower(n.extension_id) <> r.extension_key OR n.version <> r.version
    OR n.artifact_sha256 IS NULL OR lower(n.artifact_sha256) <> r.artifact_sha256
    OR n.state IS NULL OR n.state NOT IN ('under_review','corrected','withdrawn','resolved')
    THEN -1
  WHEN n.state = 'resolved' THEN 1 ELSE 0 END`;
const effective = `CASE WHEN (${status}) = 1 THEN r.decision ELSE 'incomplete' END`;
const rank = "r.severity_rank DESC, r.scanned_at DESC, r.extension_key, r.version, r.scan_id";
const recent = "r.scanned_at DESC, r.extension_key, r.version, r.scan_id";
const name = "r.name_key, " + recent;

export function catalogStatements(publication: string, view: 'inventory' | 'history', params: CatalogParams, noticeJson: string) {
  const query = (params.filter || '').trim().toLowerCase();
  const outcome = params.outcome && params.outcome !== 'all' ? params.outcome : '';
  const severity = params.severity && params.severity !== 'all' ? params.severity : '';
  const where = ['r.publication_id = ?', 'r.view = ?'];
  const args: (string | number)[] = [publication, view];
  if (query) {
    // Trigrams restrict longer searches through the posting-list primary key.
    // One- and two-character searches use the narrow metadata index.
    const chars = Array.from(query);
    if (chars.length >= 3) {
      where.push('r.scan_id IN (SELECT scan_id FROM registry_catalog_grams WHERE publication_id = ? AND gram = ?)');
      args.push(publication, chars.slice(0, 3).join(''));
    }
    where.push('instr(r.search_key, ?) > 0');
    args.push(query);
  }
  if (severity) { where.push('r.severity = ?'); args.push(severity); }
  if (outcome) { where.push(`(${effective}) = ?`); args.push(outcome); }
  const prefix = outcome ? notices : '';
  const join = outcome ? 'LEFT JOIN notice n ON n.scan_id = r.scan_id' : '';
  const bindings = outcome ? [noticeJson, ...args] : args;
  const from = `FROM registry_catalog_rows r ${join} WHERE ${where.join(' AND ')}`;
  const order = params.sort === 'name' ? name : params.sort === 'severity' ? rank : recent;
  return {
    count: { sql: `${prefix} SELECT count(*) AS count ${from}`, args: bindings },
    page: (offset: number) => ({ sql: `${prefix} SELECT r.payload ${from} ORDER BY ${order} LIMIT 24 OFFSET ?`, args: [...bindings, offset] }),
    adjustments: { sql: `${notices}
      SELECT r.decision, r.public_outcome, (${status}) AS status, count(*) AS count
      FROM registry_catalog_rows r LEFT JOIN notice n ON n.scan_id = r.scan_id
      WHERE r.publication_id = ? AND r.view = 'inventory'
        AND r.scan_id IN (SELECT scan_id FROM notice)
      GROUP BY r.decision, r.public_outcome, status`, args: [noticeJson, publication] },
  };
}
