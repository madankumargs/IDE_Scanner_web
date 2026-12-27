// Dormant offline rehearsal. No binding, route, migration or live callers.
export const QUERY_WEIGHTS = Object.freeze({ single: 8, bulk: 500 });
export const SCHEMA = `CREATE TABLE rehearsal_gate_budget (
  day INTEGER NOT NULL CHECK(day >= 0),
  scope TEXT NOT NULL CHECK(scope IN ('key','workspace','global')),
  subject TEXT NOT NULL CHECK(length(subject) BETWEEN 1 AND 96),
  units INTEGER NOT NULL CHECK(typeof(units)='integer' AND units >= 1),
  PRIMARY KEY(day,scope,subject)
) WITHOUT ROWID;`;
// Materialize all three checks before each atomic INSERT. No interactive transaction.
export const RESERVE_SQL = `
WITH wanted(scope,subject,cap) AS (
  VALUES ('key',?2,?4),('workspace',?3,?5),('global','all',?6)
), checked AS MATERIALIZED (
  SELECT w.scope,w.subject,w.cap,COALESCE(b.units,0) AS used
  FROM wanted w LEFT JOIN rehearsal_gate_budget b
  ON b.day=?1 AND b.scope=w.scope AND b.subject=w.subject
)
INSERT INTO rehearsal_gate_budget(day,scope,subject,units)
SELECT ?1,scope,subject,?7 FROM checked
WHERE (SELECT count(*) FROM checked WHERE used <= cap-?7)=3
AND NOT EXISTS(SELECT 1 FROM rehearsal_gate_budget WHERE day < ?1-1)
AND NOT EXISTS(SELECT 1 FROM rehearsal_gate_budget WHERE day > ?1)
ON CONFLICT(day,scope,subject) DO UPDATE SET units=units+excluded.units
RETURNING day,scope,subject,units`;
// Separate bounded cleanup; blocked if older rows still remain. Never delete current or previous day.
export const CLEANUP_SQL = `DELETE FROM rehearsal_gate_budget WHERE (day,scope,subject) IN (
  SELECT day,scope,subject FROM rehearsal_gate_budget WHERE day < ?1-1 ORDER BY day,scope,subject LIMIT 1000
)`;
const token = /^[A-Za-z0-9_-]{1,96}$/;
const positive = n => Number.isSafeInteger(n) && n > 0 && n <= 10_000_000;
export function reservation(input) {
  const {key,workspace,kind,caps,nowMs} = input ?? {};
  const units = QUERY_WEIGHTS[kind];
  if(typeof key !== 'string'||typeof workspace !== 'string'||!token.test(key)||!token.test(workspace)
    ||!Object.hasOwn(QUERY_WEIGHTS,kind)||!Number.isSafeInteger(nowMs)||nowMs<0||nowMs>8_640_000_000_000_000
    ||!positive(caps?.key)||!positive(caps?.workspace)||!positive(caps?.global)) throw new Error('Invalid reservation inputs');
  const day = Math.floor(nowMs/86_400_000);
  return { params:[day,key,workspace,caps.key,caps.workspace,caps.global,units], resetAtMs:(day+1)*86_400_000 };
}
// D1-shaped adapter: never authorize work on errors/ambiguous receipts. No automatic retries or refunds.
// Empty result is a generic denial (capacity or maintenance), not a claim that a specific limit was hit.
export async function reserve(db,input) {
  try {
    const {params,resetAtMs}=reservation(input);
    const answer=await db.prepare(RESERVE_SQL).bind(...params).all();
    if(answer?.success!==true||!Array.isArray(answer.results)) return {allowed:false,status:'unavailable'};
    const rows=answer.results;
    if(rows.length===0) return {allowed:false,status:'denied',resetAtMs};
    const expected=new Map([['key',[params[1],params[3]]],['workspace',[params[2],params[4]]],['global',['all',params[5]]]]);
    for(const row of rows) {
      const entry=expected.get(row?.scope);
      if(!entry||row.day!==params[0]||row.subject!==entry[0]||!Number.isSafeInteger(row.units)||row.units<params[6]||row.units>entry[1])
        return {allowed:false,status:'unavailable'};
      expected.delete(row.scope);
    }
    if(expected.size!==0) return {allowed:false,status:'unavailable'};
    return {allowed:true,status:'reserved',resetAtMs};
  } catch {
    return {allowed:false,status:'unavailable'};
  }
}
