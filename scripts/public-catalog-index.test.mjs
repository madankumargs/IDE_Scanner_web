import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { catalogIndexStatements } from './public-catalog-index.mjs';
import { catalogStatements } from '../lib/publicCatalogSql';
import { catalogNoticeSql, projectCatalogNotices } from '../lib/publicCatalogNotices';
import { publishedReportCorrections } from '../lib/publishedReportCorrections';
import { buildRegistryImportSql } from './import-public-registry-d1.mjs';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

function fixture(n = 1500) {
  const inventory = [], history = [];
  for (let i = 0; i < n; i++) {
    for (let v = 0; v < 3; v++) {
      const row = { scan_id: 'scan-' + i + '-' + v, extension_id: 'publisher.ext' + String(i).padStart(5, '0'),
        version: String(v), display_name: i === 244 ? 'Rare needle' : 'Extension ' + i, publisher: 'Publisher',
        decision: i % 2 ? 'review' : 'allow', public_outcome: i % 2 ? 'investigate' : 'clear',
        severity: 'HIGH', scanned_at: '2026-01-01', artifact_sha256: 'a'.repeat(64),
        registry: i % 2 ? 'openvsx' : 'vs-marketplace', target_platform: 'linux-x64' };
      history.push(row);
      if (v === 2) inventory.push(row);
    }
  }
  return { schema_version: 1, generated_at: '2026-01-01', products: {}, catalog: [], metrics: {}, feed: [], benchmark: {},
    inventory: { items: inventory, totals: { releases: n },
    publication: { history_count: history.length } }, history };
}

describe('catalog index budgets', () => {
  it('uses the same identity and note validity for SQL outcome filters and totals', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const data = fixture(4);
      for (const statement of catalogIndexStatements(data, 'generation')) db.exec(statement);
      const notices = data.inventory.items.map((row, i) => ({
        scan_id: row.scan_id, extension_id: row.extension_id, version: row.version,
        artifact_sha256: row.artifact_sha256, note_valid: 1,
        state: i === 1 ? 'corrected' : 'resolved',
        ...(i === 2 ? { version: 'wrong' } : i === 3 ? { note_valid: 0 } : {}),
      }));
      const query = outcome => catalogStatements('generation', 'inventory', { outcome }, JSON.stringify(notices));
      const count = outcome => Number(db.prepare(query(outcome).count.sql).get(...query(outcome).count.args).count);
      expect(count('allow')).toBe(1);
      expect(count('review')).toBe(0);
      expect(count('incomplete')).toBe(3);
      const adjustments = query('all').adjustments;
      const groups = db.prepare(adjustments.sql).all(...adjustments.args);
      expect(groups.filter(r => r.status === 1).reduce((n, r) => n + Number(r.count), 0)).toBe(1);
      expect(groups.filter(r => r.status === 0).reduce((n, r) => n + Number(r.count), 0)).toBe(1);
      expect(groups.filter(r => r.status === -1).reduce((n, r) => n + Number(r.count), 0)).toBe(2);
    } finally { db.close(); }
  });
  it('bounds the actual notice read and merged projection at 4096, including static corrections', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec("CREATE TABLE app_report_notices (scan_id TEXT PRIMARY KEY, extension_id TEXT, version TEXT, artifact_sha256 TEXT, state TEXT, public_note TEXT DEFAULT 'Public notice')");
      const insert = db.prepare('INSERT INTO app_report_notices (scan_id,extension_id,version,artifact_sha256,state) VALUES (?,?,?,?,?)');
      const correction = publishedReportCorrections()[0];
      db.exec('BEGIN');
      for (let i = 0; i < 4096; i++) insert.run('notice-' + i, 'publisher.extension', '1', 'a'.repeat(64), 'corrected');
      db.exec('COMMIT');
      const read = () => db.prepare(catalogNoticeSql).all();
      const full = read();
      expect(full).toHaveLength(4096);
      // The additional static correction would exceed the merged limit.
      expect(projectCatalogNotices(full)).toBeNull();
      db.prepare('DELETE FROM app_report_notices WHERE scan_id=?').run('notice-0');
      insert.run(correction.scan_id, correction.extension_id, correction.version, correction.artifact_sha256, 'resolved');
      const merged = projectCatalogNotices(read());
      expect(merged).toHaveLength(4096);
      expect(merged.find(n => n.scan_id === correction.scan_id)?.state).toBe('corrected');
      insert.run('overflow', 'publisher.extension', '1', 'a'.repeat(64), 'corrected');
      expect(read()).toHaveLength(4097);
      expect(projectCatalogNotices(read())).toBeNull();
      console.info('catalog notice boundary', JSON.stringify({ readRows: read().length,
        mergedRows: merged.length, mergedBytes: Buffer.byteLength(JSON.stringify(merged)) }));
    } finally { db.close(); }
  });
  it('measures storage, posting candidates, count/offset work and returned bytes on a multi-release corpus', { timeout: 60_000 }, () => {
    const db = new DatabaseSync(':memory:');
    try {
      const data = fixture();
      const initialBytes = Number(db.prepare('PRAGMA page_count').get().page_count) * Number(db.prepare('PRAGMA page_size').get().page_size);
      db.exec('BEGIN');
      for (const statement of catalogIndexStatements(data, 'generation')) db.exec(statement);
      db.exec('COMMIT');
      const bytes = Number(db.prepare('PRAGMA page_count').get().page_count) * Number(db.prepare('PRAGMA page_size').get().page_size) - initialBytes;
      const postings = Number(db.prepare('SELECT count(*) n FROM registry_catalog_grams').get().n);
      const candidateCount = gram => Number(db.prepare('SELECT count(*) n FROM registry_catalog_grams WHERE publication_id=? AND gram=?').get('generation', gram).n);
      const notices = JSON.stringify([{ scan_id: 'scan-244-2', extension_id: 'publisher.ext00244', version: '2',
        artifact_sha256: 'a'.repeat(64), state: 'corrected', note_valid: 1 }]);
      const run = (view, params, offset) => {
        const statements = catalogStatements('generation', view, params, notices);
        const count = db.prepare(statements.count.sql).get(...statements.count.args).count;
        const page = statements.page(offset);
        const rows = db.prepare(page.sql).all(...page.args);
        return { count: Number(count), rows: rows.map(r => JSON.parse(r.payload)), bytes: Buffer.byteLength(JSON.stringify(rows)) };
      };
      const rare = run('history', { filter: 'rare needle', sort: 'name' }, 0);
      const first = run('inventory', { sort: 'name' }, 0);
      const next = run('inventory', { sort: 'name' }, 24);
      const deep = run('history', { severity: 'high', sort: 'severity' }, 4488);
      const corrected = run('inventory', { outcome: 'incomplete' }, 0);
      const review = run('inventory', { outcome: 'review' }, 0);
      const statement = catalogStatements('generation', 'history', { filter: 'rare needle' }, notices).page(0);
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + statement.sql).all(...statement.args).map(r => r.detail).join('\n');
      const payloadBytes = db.prepare('SELECT view, sum(length(CAST(payload AS BLOB))) AS bytes FROM registry_catalog_rows GROUP BY view').all();
      const noticeBudget = Array.from({ length: 4096 }, (_, i) => ({
        scan_id: 'scan-' + i, extension_id: 'publisher.extension', version: '1',
        artifact_sha256: 'a'.repeat(64), state: 'corrected',
      }));
      const countStatement = catalogStatements('generation', 'history', { severity: 'high', sort: 'severity' }, notices).count;
      const countPlan = db.prepare('EXPLAIN QUERY PLAN ' + countStatement.sql).all(...countStatement.args).map(r => r.detail).join('\n');
      // Instrument evaluated catalog rows and posting-list entries. These are
      // logical SQLite visits, not D1 billed rows or VM instruction counts.
      let visits = 0, postingsVisited = 0;
      db.function('catalog_visit', id => { visits++; return id !== null ? 1 : 0; });
      db.function('catalog_posting', id => { postingsVisited++; return id; });
      const measure = statement => {
        visits = 0; postingsVisited = 0;
        const sql = statement.sql.replace('WHERE r.publication_id = ?', statement.sql.includes('registry_catalog_grams g')
          ? 'WHERE r.publication_id = ? AND catalog_posting(g.scan_id) IS NOT NULL AND catalog_visit(r.scan_id)'
          : 'WHERE r.publication_id = ? AND catalog_visit(r.scan_id)');
        const result = db.prepare(sql).all(...statement.args);
        return { visits, postingsVisited, returned: result.length, bytes: Buffer.byteLength(JSON.stringify(result)) };
      };
      const work = {};
      for (const [label, params, offset] of [
        ['rare', { filter: 'rare needle' }, 0], ['common', { filter: 'publisher' }, 0],
        ['deep', { severity: 'high', sort: 'severity' }, 4488],
      ]) {
        const statements = catalogStatements('generation', 'history', params, notices);
        work[label] = { count: measure(statements.count), page: measure(statements.page(offset)) };
      }
      const largeNotices = data.history.slice(0, 4095).map(row => ({
        scan_id: row.scan_id, extension_id: row.extension_id, version: row.version,
        artifact_sha256: row.artifact_sha256, state: 'corrected', note_valid: 1,
      }));
      const merged = projectCatalogNotices(largeNotices);
      expect(merged).toHaveLength(4096);
      const large = catalogStatements('generation', 'history', { outcome: 'incomplete' }, JSON.stringify(merged));
      work.largeNotices = { count: measure(large.count), page: measure(large.page(4000)), adjustments: measure(large.adjustments) };
      const metrics = { sqliteIndexBytes: bytes, inventoryRows: 1500, historyRows: 4500, postings,
        payloadBytes, noticeBytes: Buffer.byteLength(notices),
        maxNoticeProjectionBytes: Buffer.byteLength(JSON.stringify(noticeBudget)),
        rareCandidates: candidateCount('rar'), commonCandidates: candidateCount('pub'),
        deepOffset: 4488, countUpperBound: deep.count, countPlan,
        returnedPageBytes: first.bytes, deepPageBytes: deep.bytes, work };
      console.info('catalog SQLite budget', JSON.stringify(metrics));
      expect(bytes).toBeLessThan(100_000_000);
      expect(postings).toBeLessThan(4500 * 100);
      expect(metrics.maxNoticeProjectionBytes).toBeLessThan(2_000_000);
      expect(payloadBytes).toHaveLength(2);
      expect(countPlan).toMatch(/INDEX/);
      expect(work.rare.count.postingsVisited).toBe(3);
      expect(work.rare.page.visits).toBeLessThanOrEqual(3);
      expect(work.common.count.postingsVisited).toBe(4500);
      expect(work.common.page.visits).toBeLessThanOrEqual(4500);
      expect(work.deep.page.returned).toBe(12);
      expect(work.deep.page.visits).toBeGreaterThanOrEqual(4488);
      expect(work.deep.page.visits).toBeLessThanOrEqual(4500);
      expect(work.largeNotices.count.returned).toBe(1);
      expect(work.largeNotices.page.returned).toBe(24);
      expect(work.largeNotices.count.visits).toBeLessThanOrEqual(4500);
      expect(work.largeNotices.adjustments.visits).toBeLessThanOrEqual(1500);
      expect(metrics.rareCandidates).toBe(3);
      expect(metrics.commonCandidates).toBe(4500);
      expect(plan).toMatch(/registry_catalog_grams|PRIMARY KEY/);
      expect(rare.count).toBe(3);
      expect(corrected.rows[0]?.scan_id).toBe('scan-244-2');
      expect(review.count).toBe(750);
      expect(first.rows).toHaveLength(24);
      expect(next.rows).toHaveLength(24);
      expect(new Set([...first.rows, ...next.rows].map(r => r.scan_id)).size).toBe(48);
      expect(deep.rows).toHaveLength(12);
      expect(first.bytes).toBeLessThan(30_000);
    } finally { db.close(); }
  });

  it('rejects missing or conflicting artifact membership before publishing an index', () => {
    const data = fixture(2);
    data.history[2] = { ...data.history[2], registry: 'openvsx' };
    expect(() => catalogIndexStatements(data, 'generation')).toThrow(/Mismatched/);
    data.history.pop();
    expect(() => catalogIndexStatements(data, 'generation')).toThrow(/Incomplete/);
  });

  it('keeps index import off by default and stages the completion marker before activation when opted in', () => {
    const data = fixture(1);
    const row = data.inventory.items[0];
    Object.assign(row, { scanner_build: 'a'.repeat(40), ruleset_version: 'r', coverage_percent: 100 });
    Object.assign(data.inventory.publication, { release_id: 'r', policy_version: 'p', ruleset_version: 'r',
      score_schema_version: '2', scanner_build: 'a'.repeat(40), accuracy_gate_corpus_id: 'c',
      accuracy_gate_corpus_version: '1', accuracy_gate_sha256: 'b'.repeat(64) });
    const plain = buildRegistryImportSql(data, { publicationId: 'p', catalogIndex: false }).statements.join('\n');
    expect(plain).not.toContain('registry_catalog_');
    const indexed = buildRegistryImportSql(data, { publicationId: 'p', catalogIndex: true }).statements.join('\n');
    expect(indexed.indexOf('INSERT INTO registry_catalog_manifest')).toBeGreaterThan(indexed.lastIndexOf('INSERT INTO registry_catalog_grams'));
    expect(indexed.indexOf('INSERT INTO registry_catalog_manifest')).toBeLessThan(indexed.indexOf('INSERT OR REPLACE INTO registry_publication_state'));
  });
});
