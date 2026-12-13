"""Rehearse a catalog-only database split with synthetic rows and repository SQL.

Run from the repository root: python3 scripts/rehearse-registry-split.py.
Creates temporary local SQLite files only; no tokens, network, or production access.
Does not validate D1 runtime behavior, live routing, or real report parity.
"""

import hashlib
import json
import pathlib
import sqlite3
import tempfile
ROOT=pathlib.Path.cwd()
REG=ROOT/'d1/migrations-registry'
SCAN=ROOT/'d1/migrations'
NOW='2026-12-12T00:00:00Z'
D='a'*64
PUB=('registry_publications','registry_publication_state','registry_section_chunks_v2','registry_product_chunks_v2')
checks=[]
def check(name, result):
    if not result:
        raise RuntimeError(f"FAIL: {name}")
    checks.append(name)
def conn(path, ro=False):
    c=sqlite3.connect(f'file:{path}?mode=ro' if ro else path, uri=ro)
    c.execute('PRAGMA foreign_keys=ON')
    return c
def schema(c, path):
    for p in sorted(path.glob('*.sql')): c.executescript(p.read_text())
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def payloads(n, total):
    size, remainder=divmod(total,n)
    return ('x'*(size+(i<remainder)) for i in range(n))
def insert_json_chunks(c, table, keys, split_sizes):
    for key,sizes in zip(keys,split_sizes):
        sizes=list(sizes)
        frame=json.dumps({'id':key,'padding':''},separators=(',',':'))
        frame=frame[:-2]+'x'*(sum(sizes)-len(frame))+frame[-2:]
        assert sum(sizes)==len(frame)
        pos=0
        for index,size in enumerate(sizes):
            c.execute(f'INSERT INTO {table} VALUES(?,?,?,?,?)',('catalog-live',key,index,NOW,frame[pos:pos+size]))
            pos+=size
def generation_rows(c, p, pub='catalog-live'):
    col='id' if p=='registry_publications' else 'publication_id'
    return c.execute(f'SELECT * FROM {p} WHERE {col}=? ORDER BY 1,2,3',(pub,)).fetchall()
def snapshot(c, pub):
    return {t:generation_rows(c,t,pub) for t in PUB}
def count(c, table): return c.execute(f'SELECT COUNT(*) FROM {table}').fetchone()[0]
def verify(dest, cur, expected):
    pointer=dest.execute("SELECT publication_id FROM registry_publication_state WHERE state_key='active'").fetchone()
    return pointer==(cur,) and snapshot(dest,cur)==expected
def setup_report(c, ident, purpose, user=None):
    job='job-'+ident
    c.execute("INSERT INTO app_scan_jobs(id,extension_id,version,status,scan_purpose,requested_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",(job,'example.extension','1.2.3','complete',purpose,user,NOW,NOW))
    c.execute("INSERT INTO app_scan_reports(scan_id,job_id,extension_id,version,artifact_sha256,report_json,created_at) VALUES(?,?,?,?,?,?,?)",(ident,job,'example.extension','1.2.3',D,json.dumps({'synthetic':ident}),NOW))
    return job
def release(c, ident, active):
    c.execute("""INSERT INTO app_scan_publication_releases(
      id,policy_version,ruleset_version,score_schema_version,scanner_build,expected_reports,report_count_at_activation,active,created_at,
      accuracy_gate_corpus_id,accuracy_gate_corpus_version,accuracy_gate_sha256) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
      (ident,'policy','rules','score','b'*40,1,1,active,NOW,'fixture','1',D))
def seed_legacy(c):
    for id in ('owner','stranger'):
        c.execute('INSERT INTO app_users(id,email,provider_subject,created_at,updated_at) VALUES(?,?,?,?,?)',(id,id+'@example.test',id,NOW,NOW))
    pub=setup_report(c,'public-scan','public_intelligence')
    older=setup_report(c,'unpublished-scan','public_intelligence')
    owner=setup_report(c,'private-scan','user_request','owner')
    guest=setup_report(c,'guest-scan','guest_trial')
    c.execute('INSERT INTO app_scan_job_subscribers VALUES(?,?,?)',(owner,'owner',NOW))
    c.execute('INSERT INTO app_guest_scan_access VALUES(?,?,?,?)',(guest,'fake-token-hash','fake-trial',NOW))
    release(c,'active-release',1)
    release(c,'older-release',0)
    for rel,id in [('active-release','public-scan'),('older-release','unpublished-scan')]:
        c.execute('INSERT INTO app_scan_publication_release_reports VALUES(?,?,?,?,?)',(rel,id,'example.extension','1.2.3',D))
    for id in ('catalog-live','catalog-not-active'):
        c.execute('INSERT INTO registry_publications VALUES(?,?,?)',(id,NOW,NOW))
    c.execute('INSERT INTO registry_publication_state VALUES(?,?,?)',('active','catalog-live',NOW))
    sections=('metrics','feed','inventory','history','catalog','benchmark','extra')
    for table, names, n, size, width in (
        ('registry_section_chunks_v2', sections, 21, 1308909, 3),
        ('registry_product_chunks_v2', ['example.e'+str(i) for i in range(198)], 395, 18283825, 2)):
        lengths=[len(v) for v in payloads(n,size)]
        insert_json_chunks(c, table, names, (lengths[k:k+width] for k in range(0,n,width)))
    c.execute('INSERT INTO registry_section_chunks_v2 VALUES(?,?,?,?,?)',('catalog-not-active','unpublished',0,NOW,'should not copy'))
    c.commit()
def statements():
    s=(ROOT/'lib/cloudflareDeepScan.ts').read_text()
    s=s[s.index('export async function getCloudflareScanProduct'):s.index('export async function getCloudflareLatestScanProduct')]
    return [k for k in s.split('`') if 'SELECT report.' in k]
sql_public,sql_member,sql_guest=statements()
with tempfile.TemporaryDirectory() as d:
    p=pathlib.Path(d)
    paths={k:p/(k+'.sqlite') for k in ('legacy','backup','catalog','scan')}
    legacy=conn(paths['legacy']); schema(legacy,REG); seed_legacy(legacy); legacy.close()
    before=digest(paths['legacy'])
    source=conn(paths['legacy'],True)
    backup=conn(paths['backup']); source.backup(backup); backup.close()
    restored=conn(paths['backup'],True)
    check('snapshot backup can be reopened with SQLite integrity OK',restored.execute('PRAGMA integrity_check').fetchone()==('ok',))
    check('backup preserves all four synthetic scan identities',count(restored,'app_scan_reports')==4)
    catalog=conn(paths['catalog']); schema(catalog,REG)
    scan=conn(paths['scan']); schema(scan,SCAN)
    cur=restored.execute("SELECT publication_id FROM registry_publication_state WHERE state_key='active'").fetchone()[0]
    expected=snapshot(restored,cur)
    check('real Registry and Scan migrations apply to empty isolated targets',all(c.execute("SELECT COUNT(*) FROM sqlite_master WHERE name='app_scan_jobs_claim_build_idx'").fetchone()==(1,) for c in (catalog,scan)))
    with catalog:
        for table in (PUB[0],PUB[2],PUB[3],PUB[1]):
            rows=expected[table]
            catalog.executemany(f'INSERT INTO {table} VALUES({",".join("?" for _ in rows[0])})',rows)
        assert verify(catalog,cur,expected)
    check('active catalog pointer and all 416 payload rows match exactly',verify(catalog,cur,expected) and len(expected[PUB[2]])+len(expected[PUB[3]])==416)
    registry_code=(ROOT/'lib/cloudflareRegistry.ts').read_text()
    section=registry_code.split('const ACTIVE_SECTION_QUERY = `')[1].split('`')[0]
    product=registry_code.split('const ACTIVE_PRODUCT_QUERY = `')[1].split('`')[0]
    def parsed(c, query, key):
        chunks=c.execute(query,(key,)).fetchall()
        return json.loads(''.join(r[0] for r in chunks if r[0]))
    check('actual catalog queries reconstruct valid identical JSON by chunk order',
        all(parsed(catalog,section,k)==parsed(restored,section,k) for k in ('metrics','feed','inventory','history','catalog','benchmark')) and
        parsed(catalog,product,'EXAMPLE.E0')==parsed(restored,product,'example.e0'))
    check('inactive generation not copied or promoted',count(catalog,PUB[0])==1 and count(catalog,PUB[2])==21)
    check('no legacy users, sessions, jobs or report rows copied into catalog',all(count(catalog,t)==0 for t in ('app_users','app_sessions','app_scan_jobs','app_scan_reports')))
    catalog.execute("UPDATE registry_product_chunks_v2 SET payload='corrupt' WHERE extension_id='example.e0' AND chunk_index=0")
    check('single altered copy fails parity',not verify(catalog,cur,expected))
    catalog.rollback()
    catalog.execute("DELETE FROM registry_section_chunks_v2 WHERE section='metrics' AND chunk_index=0")
    check('missing chunk fails parity',not verify(catalog,cur,expected))
    catalog.rollback()
    catalog.execute("UPDATE registry_publication_state SET publication_id='wrong' WHERE state_key='active'")
    check('invalid active pointer fails cutover gate',not verify(catalog,cur,expected))
    catalog.rollback()
    check('simulated rollback restores original catalog snapshot and report storage',verify(restored,cur,expected) and count(restored,'app_scan_reports')==4 and verify(catalog,cur,expected))
    args=lambda id:(id,'example.extension','1.2.3')
    check('actual exact public SQL returns active attested report',bool(restored.execute(sql_public,args('public-scan')).fetchone()))
    check('actual exact public SQL denies unpublished and private reports',all(not restored.execute(sql_public,args(i)).fetchone() for i in ('unpublished-scan','private-scan','guest-scan')))
    check('actual member SQL preserves owner-only receipt',bool(restored.execute(sql_member,args('private-scan')+('owner',)).fetchone()) and not restored.execute(sql_member,args('private-scan')+('stranger',)).fetchone())
    check('actual guest SQL preserves token-only receipt',bool(restored.execute(sql_guest,args('guest-scan')+('fake-token-hash',)).fetchone()) and not restored.execute(sql_guest,args('guest-scan')+('incorrect',)).fetchone())
    check('changing only catalog binding does not make legacy private reports readable in scan-data',not scan.execute(sql_member,args('private-scan')+('owner',)).fetchone())
    check('source file digest unchanged',digest(paths['legacy'])==before)
    check('new catalog-only fixture stays below 25 MB',paths['catalog'].stat().st_size<25_000_000)
    for i,k in enumerate(checks,1): print(f'PASS {i:02d} {k}')
    print(json.dumps({'checks':len(checks),'catalog_bytes':paths['catalog'].stat().st_size,'real_production_data_used':False,'actual_worker_routes_tested':False,'production_writes':0}))
