// Offline only: no production imports, migrations, bindings or network calls.
export const SCHEMA = `
CREATE TABLE identity (
 registry TEXT NOT NULL CHECK(registry IN ('vs-marketplace','openvsx')),
 extension_id TEXT NOT NULL CHECK(length(extension_id) BETWEEN 3 AND 128 AND extension_id=lower(extension_id)),
 due INTEGER NOT NULL CHECK(due>=0),
 phase TEXT NOT NULL DEFAULT 'ready' CHECK(phase IN ('ready','leased','fanout')),
 lease_until INTEGER NOT NULL DEFAULT 0,
 fence INTEGER NOT NULL DEFAULT 0,
 generation INTEGER NOT NULL DEFAULT 0,
 state TEXT NOT NULL DEFAULT 'unknown' CHECK(state IN ('unknown','observed')),
 version TEXT CHECK(version IS NULL OR length(version) BETWEEN 1 AND 128),
 observed_at INTEGER,
 PRIMARY KEY(registry,extension_id)
) WITHOUT ROWID;
CREATE INDEX identity_ready ON identity(registry,phase,due,extension_id);
CREATE INDEX identity_expired ON identity(phase,lease_until,registry,extension_id);
CREATE INDEX identity_fanout ON identity(phase,registry,extension_id);
CREATE TABLE watch (
 registry TEXT NOT NULL, extension_id TEXT NOT NULL, team TEXT NOT NULL CHECK(length(team) BETWEEN 1 AND 96),
 applied_generation INTEGER NOT NULL DEFAULT 0,
 baseline TEXT, observed TEXT,
 PRIMARY KEY(registry,extension_id,team),
 FOREIGN KEY(registry,extension_id) REFERENCES identity(registry,extension_id)
) WITHOUT ROWID;
CREATE INDEX pending_watch ON watch(registry,extension_id,applied_generation,team);
`;
// Recover only a bounded page of expired leases. Fence is incremented on each claim.
export const RECOVER = `UPDATE identity SET phase='ready'
WHERE (registry,extension_id) IN (
 SELECT registry,extension_id FROM identity WHERE phase='leased' AND lease_until<=?1
 ORDER BY lease_until,registry,extension_id LIMIT 8
) RETURNING registry,extension_id`;
// Separate provider pages preserve the existing 80/8 upstream budget. Lease duration and time are fixture inputs.
export const CLAIM = `UPDATE identity SET phase='leased',lease_until=?2,fence=fence+1
WHERE (registry,extension_id) IN (
 SELECT registry,extension_id FROM identity WHERE registry=?1 AND phase='ready' AND due<=?3
 ORDER BY due,extension_id LIMIT CASE ?1 WHEN 'vs-marketplace' THEN 80 ELSE 8 END
) RETURNING registry,extension_id,fence`;
// Compare-and-set fence prevents an expired claimant from publishing stale metadata.
// Unknown preserves the prior version but never claims a fresh observation.
export const FINISH = `UPDATE identity SET
 generation=generation+CASE WHEN ?4 IS NOT NULL AND version IS NOT ?4 THEN 1 ELSE 0 END,
 phase=CASE WHEN ?4 IS NOT NULL AND version IS NOT ?4 THEN 'fanout' ELSE 'ready' END,
 state=CASE WHEN ?4 IS NULL THEN 'unknown' ELSE 'observed' END,
 version=coalesce(?4,version),
 observed_at=CASE WHEN ?4 IS NULL THEN observed_at ELSE ?5 END,
 due=?6
WHERE registry=?1 AND extension_id=?2 AND fence=?3 AND phase='leased' AND lease_until>?5
RETURNING generation,phase`;
// Monotonic generation is the checkpoint. Repeated/concurrent calls select only pending
// rows by the covering index. No full workspace JSON read. Page applies observations only,
// not actual release events, badges, notifications or auth-dependent workspace writes.
export const FANOUT_PAGE = `UPDATE watch SET
 observed=(SELECT version FROM identity WHERE registry=?1 AND extension_id=?2),
 baseline=coalesce(baseline,(SELECT version FROM identity WHERE registry=?1 AND extension_id=?2)),
 applied_generation=?3
WHERE (registry,extension_id,team) IN (
 SELECT registry,extension_id,team FROM watch WHERE registry=?1 AND extension_id=?2 AND applied_generation<?3
 ORDER BY applied_generation,team LIMIT 100
) AND EXISTS (SELECT 1 FROM identity WHERE registry=?1 AND extension_id=?2 AND generation=?3 AND phase='fanout')
RETURNING team,applied_generation`;
export const FANOUT_DONE = `UPDATE identity SET phase='ready'
WHERE registry=?1 AND extension_id=?2 AND generation=?3 AND phase='fanout'
AND NOT EXISTS(SELECT 1 FROM watch WHERE registry=?1 AND extension_id=?2 AND applied_generation<?3)
RETURNING generation`;
export const NEXT_FANOUT = `SELECT registry,extension_id,generation FROM identity WHERE phase='fanout' AND (registry,extension_id)>(?1,?2) ORDER BY registry,extension_id LIMIT 1`;
export const FIRST_FANOUT = `SELECT registry,extension_id,generation FROM identity WHERE phase='fanout' ORDER BY registry,extension_id LIMIT 1`;
// New memberships must initialize atomically from the current identity generation/observation,
// never from a stale cursor. This sample establishes a baseline and produces no historical event.
export const ADD_WATCH = `INSERT INTO watch(registry,extension_id,team,applied_generation,baseline,observed)
SELECT registry,extension_id,?3,generation,version,version FROM identity
WHERE registry=?1 AND extension_id=?2 ON CONFLICT DO NOTHING`;
// Query one member; metadata health is not scan readiness. Never mark skipped/pending/expired
// or failed observations current; expiry is supplied by trusted clock/cadence in adoption.
export const WATCH_STATUS = `SELECT CASE
 WHEN i.phase='fanout' AND w.applied_generation<i.generation THEN 'deferred'
 WHEN i.state!='observed' OR i.observed_at IS NULL THEN 'unknown'
 WHEN i.phase='leased' OR i.due<=?4 THEN 'deferred'
 ELSE 'observed_metadata' END AS status,w.observed
FROM watch w JOIN identity i ON i.registry=w.registry AND i.extension_id=w.extension_id
WHERE w.registry=?1 AND w.extension_id=?2 AND w.team=?3`;
