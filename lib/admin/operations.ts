import 'server-only';
import { randomUUID } from 'node:crypto';
import { privateDb } from '@/lib/cloudflarePrivate';
import type { AdminFilters } from './data';
import { isAdminUser } from './access';
import { adminRoles } from './permissions';
import { auditedMutation, OperationError, requiredText, revision } from './mutations';
function redactFailure(value:unknown) {
 return String(value||'').slice(0,3000).replace(/\b(?:ghp_|github_pat_|gr_)[A-Za-z0-9_-]{16,}/g,'[redacted]').replace(/Bearer\s+\S+/gi,'Bearer [redacted]').replace(/(password|secret|token|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi,'$1=[redacted]').replace(/https?:\/\/[^\s]+/g,value=>{try{const url=new URL(value);return url.origin+url.pathname;}catch{return '[URL]';}});
}
export type OperationRow = Record<string,string|number|null>;
export type OperationResult = {title:string;columns:string[];rows:OperationRow[];next:boolean;note?:string;metrics?:{label:string;value:string|number}[];details?:{title:string;columns:string[];rows:OperationRow[]}[]};
export async function readOperations(section:string,f:AdminFilters,id=''):Promise<OperationResult> {
 const db=privateDb(), offset=(f.page-1)*50, dates=[f.from+'T00:00:00.000Z',f.until];
 const rows=async(sql:string,...values:unknown[]) => (await db.prepare(sql).bind(...values).all<OperationRow>()).results;
 const table=async(title:string,columns:string[],sql:string,values:unknown[]=[],note?:string):Promise<OperationResult> => {const data=await rows(sql,...values);return{title,columns,rows:data.slice(0,50),next:data.length>50,note};};
 const query=`%${f.q}%`;
 if(section==='jobs') {
  const result=await table('Scan investigation',['id','extension_id','version','status','lifecycle_stage','attempt_count','updated_at'],`SELECT id,extension_id,version,status,lifecycle_stage,attempt_count,updated_at FROM app_scan_jobs WHERE created_at>=? AND created_at<? AND (extension_id LIKE ? OR id=? OR status LIKE ?) ORDER BY created_at DESC,id LIMIT 51 OFFSET ?`,[...dates,query,f.q,query,offset]);
  if(id) result.details=[{title:'Recorded stage history',columns:['created_at','stage','event_type'],rows:await rows('SELECT created_at,stage,event_type FROM app_scan_job_events WHERE job_id=? ORDER BY created_at DESC,id DESC LIMIT 100',id)},{title:'Job identity and progress',columns:['id','extension_id','version','status','lifecycle_stage','runner_id','attempt_count','created_at','started_at','completed_at','updated_at','error','callback_error'],rows:(await rows('SELECT id,extension_id,version,status,lifecycle_stage,runner_id,attempt_count,created_at,started_at,completed_at,updated_at,error,callback_error FROM app_scan_jobs WHERE id=?',id)).map(row=>({...row,error:redactFailure(row.error),callback_error:redactFailure(row.callback_error)}))}];
  result.note='Retry applies only to failed jobs, at most three automatic attempts. Queued and running jobs cannot be reset here. Raw event payloads and credentials are excluded.';return result;
 }
 if(section==='funnel') {
  const data=await rows(`WITH a AS(SELECT session_id,MIN(occurred_at) t FROM app_analytics_events WHERE name='page_view' AND path='/registry' AND session_id!='' AND occurred_at>=? AND occurred_at<? GROUP BY session_id),b AS(SELECT e.session_id,MIN(e.occurred_at) t FROM app_analytics_events e JOIN a ON a.session_id=e.session_id WHERE e.name='public_report_viewed' AND e.occurred_at>=a.t AND e.occurred_at<? GROUP BY e.session_id),c AS(SELECT e.session_id,MIN(e.occurred_at) t FROM app_analytics_events e JOIN b ON b.session_id=e.session_id WHERE e.name='deep_scan_requested' AND e.occurred_at>=b.t AND e.occurred_at<? GROUP BY e.session_id),d AS(SELECT e.session_id,MIN(e.occurred_at) t FROM app_analytics_events e JOIN c ON c.session_id=e.session_id WHERE e.name='watch_created' AND e.occurred_at>=c.t AND e.occurred_at<? GROUP BY e.session_id),z AS(SELECT e.session_id,MIN(e.occurred_at) t FROM app_analytics_events e JOIN d ON d.session_id=e.session_id WHERE e.name='workspace_created' AND e.occurred_at>=d.t AND e.occurred_at<? GROUP BY e.session_id) SELECT '1. Registry visited' AS stage,count(*) AS sessions FROM a UNION ALL SELECT '2. Public report opened',count(*) FROM b UNION ALL SELECT '3. Deep Scan requested',count(*) FROM c UNION ALL SELECT '4. Monitoring enabled',count(*) FROM d UNION ALL SELECT '5. Workspace created',count(*) FROM z`,...dates,f.until,f.until,f.until,f.until);
  const first=Number(data[0]?.sessions||0);for(const row of data)row.percent_of_entry=first?Math.round(Number(row.sessions)/first*1000)/10:null;
  return{title:'Ordered conversion funnel',columns:['stage','sessions','percent_of_entry'],rows:data,next:false,note:'Ordered events within a consenting 30-minute session, bounded by the selected period. Alternative journeys and users who decline analytics are excluded. This is not a count of all customer conversions.'};
 }
 if(section==='monitoring') return table('Workspace monitoring health',['team_id','name','watches','last_checked_at','next_check_at','status','pending_releases'],`SELECT t.id AS team_id,t.name,json_array_length(json_extract(CASE WHEN json_valid(s.state_json) THEN s.state_json ELSE '{}' END,'$.watchlist')) AS watches,json_extract(s.state_json,'$.monitoring.last_checked_at') AS last_checked_at,json_extract(s.state_json,'$.monitoring.next_check_at') AS next_check_at,coalesce(json_extract(s.state_json,'$.monitoring.status'),'unknown') AS status,(SELECT count(*) FROM json_each(json_extract(s.state_json,'$.release_events')) WHERE json_extract(value,'$.state') NOT IN ('superseded','resolved')) AS pending_releases FROM app_teams t JOIN (SELECT team_id,CASE WHEN json_valid(state_json) THEN state_json ELSE '{}' END AS state_json FROM app_team_state) s ON s.team_id=t.id WHERE t.name LIKE ? ORDER BY coalesce(last_checked_at,'') ASC,t.id LIMIT 51 OFFSET ?`,[query,offset],'Missing check timestamps remain unknown. Open Operational alerts for delayed queues and failed delivery incidents.');
 if(section==='accounts') {
  const result=await table('Account directory',['id','email','display_name','provider','created_at'],`SELECT id,email,display_name,provider,created_at FROM app_users WHERE email LIKE ? OR display_name LIKE ? OR id=? ORDER BY created_at DESC,id LIMIT 51 OFFSET ?`,[query,query,f.q,offset]);
  if(id) result.details=[{title:'Workspace memberships',columns:['name','role','created_at'],rows:await rows('SELECT t.name,m.role,m.created_at FROM app_team_members m JOIN app_teams t ON t.id=m.team_id WHERE m.user_id=? ORDER BY m.created_at DESC LIMIT 100',id)},{title:'Recent requested scans',columns:['id','extension_id','version','status','created_at'],rows:await rows('SELECT id,extension_id,version,status,created_at FROM app_scan_jobs WHERE requested_by=? ORDER BY created_at DESC LIMIT 50',id)},{title:'Recorded activity',columns:['name','path','occurred_at'],rows:await rows('SELECT name,path,occurred_at FROM app_analytics_events WHERE user_id=? AND occurred_at>=? AND occurred_at<? ORDER BY occurred_at DESC LIMIT 100',id,...dates)}];
  result.note='Date range applies to activity details. The directory covers all accounts. Browsing events exist only where consent was granted; operational login records are separate. No impersonation or session secrets are exposed.';return result;
 }
 if(section==='keys') return table('Workspace API keys',['id','team_id','label','key_prefix','scopes_json','last_used_at','expires_at','revoked_at','requests_in_period'],`SELECT k.id,k.team_id,k.label,k.key_prefix,k.scopes_json,k.last_used_at,k.expires_at,k.revoked_at,coalesce((SELECT sum(requests) FROM app_api_key_usage u WHERE u.key_id=k.id AND u.day>=? AND u.day<=?),0) AS requests_in_period FROM app_workspace_api_keys k WHERE k.label LIKE ? OR k.id=? OR k.team_id=? ORDER BY k.created_at DESC,k.id LIMIT 51 OFFSET ?`,[f.from,f.to,query,f.q,f.q,offset],'Secrets and credential hashes are never returned. Expired or revoked keys stop authenticating immediately. Request totals start after this feature is deployed.');
 if(section==='usage') {
  const result=await table('Reported AI usage',['provider','model','requests','usage_known','input_tokens','output_tokens','known_cost_usd'],`SELECT provider,model,count(*) AS requests,sum(CASE WHEN input_tokens IS NOT NULL AND output_tokens IS NOT NULL THEN 1 ELSE 0 END) AS usage_known,sum(input_tokens) AS input_tokens,sum(output_tokens) AS output_tokens,sum(CASE WHEN input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND input_usd_per_million IS NOT NULL AND output_usd_per_million IS NOT NULL THEN (input_tokens*input_usd_per_million+output_tokens*output_usd_per_million)/1000000.0 ELSE NULL END) AS known_cost_usd FROM app_llm_usage WHERE occurred_at>=? AND occurred_at<? AND model LIKE ? GROUP BY provider,model ORDER BY requests DESC LIMIT 51 OFFSET ?`,[...dates,query,offset],'Cost includes only requests with provider-reported usage and a pricing snapshot. Unknown token usage or pricing is not zero. Pricing changes apply to future requests.');
  result.details=[{title:'Configured USD pricing per million tokens',columns:['provider','model','input_usd_per_million','output_usd_per_million','revision','updated_at'],rows:await rows('SELECT provider,model,input_usd_per_million,output_usd_per_million,revision,updated_at FROM app_llm_pricing ORDER BY provider,model LIMIT 100')}];return result;
 }
 if(section==='access') return table('Admin access',['email','role','active','updated_at','user_id'],
  `SELECT u.email,m.role,m.active,m.updated_at,m.user_id
   FROM app_admin_members m JOIN app_users u ON u.id=m.user_id
   WHERE u.email LIKE ? OR m.user_id LIKE ? ORDER BY m.updated_at DESC LIMIT 51 OFFSET ?`,
  [query,query,offset], 'Only the owner can grant or revoke roles. Use the email of an existing account. Owner access cannot be changed here.');
 if(section==='audit') return table('Administrative audit trail',['actor_id','action','subject','outcome','details_json','occurred_at'],`SELECT actor_id,action,subject,outcome,details_json,occurred_at FROM app_admin_audit WHERE occurred_at>=? AND occurred_at<? AND (action LIKE ? OR actor_id LIKE ? OR subject LIKE ?) ORDER BY occurred_at DESC,id LIMIT 51 OFFSET ?`,[...dates,query,query,query,offset]);
 if(section==='incidents') return table('Operational incidents',['fingerprint','severity','kind','subject','summary','state','last_seen_at','notification_state'],`SELECT fingerprint,severity,kind,subject,summary,state,last_seen_at,notification_state FROM app_admin_incidents WHERE summary LIKE ? OR kind LIKE ? ORDER BY CASE state WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END,last_seen_at DESC LIMIT 51 OFFSET ?`,[query,query,offset],'Conditions are evaluated every five minutes. Acknowledgement records ownership; resolution follows the underlying condition. Optional outgoing webhook notifications require explicit deployment configuration.');
 if(section==='notices') return table('Report notices',['scan_id','extension_id','version','state','public_note','revision','updated_at'],`SELECT scan_id,extension_id,version,state,public_note,revision,updated_at FROM app_report_notices WHERE extension_id LIKE ? OR scan_id=? ORDER BY updated_at DESC LIMIT 51 OFFSET ?`,[query,f.q,offset],'Public notices are separate from immutable scan evidence. Corrections describe the issue; a new scan must be generated to replace an assessment.');
 if(section==='quality') {
  const result=await table('Reported detection cases',['id','scan_id','rule_id','label','rationale','revision','updated_at'],`SELECT id,scan_id,rule_id,label,rationale,revision,updated_at FROM app_quality_cases WHERE rule_id LIKE ? OR scan_id=? OR id=? ORDER BY updated_at DESC LIMIT 51 OFFSET ?`,[query,f.q,f.q,offset],'These are selected, reported cases. Counts do not establish overall detector accuracy or false-positive rates. Each review preserves the previous review history.');
  result.details=[{title:'Reported outcomes by rule',columns:['rule_id','label','cases'],rows:await rows('SELECT rule_id,label,count(*) AS cases FROM app_quality_cases WHERE updated_at>=? AND updated_at<? GROUP BY rule_id,label ORDER BY rule_id,label',...dates)}];
  if(id)result.details.push({title:'Review history and disagreements',columns:['label','rationale','actor_id','occurred_at'],rows:await rows('SELECT label,rationale,actor_id,occurred_at FROM app_quality_reviews WHERE case_id=? ORDER BY occurred_at DESC,id LIMIT 100',id)});return result;
 }
 throw new OperationError('Unknown section.',404);
}
export async function operate(action:string,b:Record<string,unknown>,actor:string) {
 const db=privateDb(),now=new Date().toISOString(),reason=requiredText(b,'reason',1000);
 if(action==='retry') {
  const id=requiredText(b,'id',200), updated=requiredText(b,'updated_at',40);
  await auditedMutation(db.prepare(`UPDATE app_scan_jobs SET status='queued',lifecycle_stage='queued',runner_id=NULL,error=NULL,callback_error=NULL,started_at=NULL,completed_at=NULL,updated_at=? WHERE id=? AND updated_at=? AND status='failed' AND attempt_count<3 AND NOT EXISTS(SELECT 1 FROM app_scan_jobs other WHERE other.id!=app_scan_jobs.id AND other.extension_id=app_scan_jobs.extension_id AND other.version=app_scan_jobs.version AND other.status IN ('queued','running'))`).bind(now,id,updated),actor,'scan.retry',id,{reason});return{ok:true};
 }
 if(action==='expire-key') {const id=requiredText(b,'id',200),expires=requiredText(b,'expires_at',40);if(!Number.isFinite(Date.parse(expires))||Date.parse(expires)<=Date.now())throw new OperationError('Choose a future expiry.');await auditedMutation(db.prepare('UPDATE app_workspace_api_keys SET expires_at=? WHERE id=? AND revoked_at IS NULL').bind(new Date(expires).toISOString(),id),actor,'key.expiry',id,{expires_at:expires,reason});return{ok:true};}
 if(action==='revoke-key') {const id=requiredText(b,'id',200);await auditedMutation(db.prepare('UPDATE app_workspace_api_keys SET revoked_at=? WHERE id=? AND revoked_at IS NULL').bind(now,id),actor,'key.revoke',id,{reason});return{ok:true};}
 if(action==='role') {
  if(!isAdminUser(actor)) throw new OperationError('Only the owner can manage admin access.',403);
  const role=requiredText(b,'role',40);
  if(!adminRoles.includes(role as typeof adminRoles[number])) throw new OperationError('Invalid role.');
  if(typeof b.active!=='boolean') throw new OperationError('Choose whether access is active.');
  // Resolve once, then retain the existing account ID as the only role key.
  // An email address alone never authorizes a request.
  let id:string;
  if ('email' in b) {
   const email=requiredText(b,'email',254).toLowerCase();
   if ('user_id' in b || !/^[^@\s]+@[^@\s]+$/.test(email)) throw new OperationError('Enter one account email.');
   const matches=await db.prepare('SELECT id FROM app_users WHERE email=? COLLATE NOCASE LIMIT 2').bind(email).all<{id:string}>();
   if(matches.results.length!==1) throw new OperationError('Use the email of one existing account.',404);
   id=matches.results[0].id;
  } else {
   id=requiredText(b,'user_id',200);
   if(!await db.prepare('SELECT id FROM app_users WHERE id=?').bind(id).first()) throw new OperationError('Choose an existing account.',404);
  }
  if(isAdminUser(id)) throw new OperationError('Owner access is managed in deployment configuration.');
  await auditedMutation(db.prepare('INSERT INTO app_admin_members(user_id,role,active,updated_by,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,active=excluded.active,updated_by=excluded.updated_by,updated_at=excluded.updated_at').bind(id,role,b.active===false?0:1,actor,now),actor,'access.role',id,{role,active:b.active!==false,reason});return{ok:true};
 }
 if(action==='acknowledge') {const id=requiredText(b,'id',300);await auditedMutation(db.prepare("UPDATE app_admin_incidents SET state='acknowledged',acknowledged_by=?,acknowledged_at=? WHERE fingerprint=? AND state='open'").bind(actor,now,id),actor,'incident.acknowledge',id,{reason});return{ok:true};}
 if(action==='pricing') {
  const provider=requiredText(b,'provider',80),model=requiredText(b,'model',100),input=Number(b.input_rate),output=Number(b.output_rate);
  if(!Number.isFinite(input)||!Number.isFinite(output)||input<0||output<0||input>100000||output>100000)throw new OperationError('Enter valid non-negative USD prices.');
  await auditedMutation(db.prepare('INSERT INTO app_llm_pricing(provider,model,input_usd_per_million,output_usd_per_million,updated_by,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(provider,model) DO UPDATE SET input_usd_per_million=excluded.input_usd_per_million,output_usd_per_million=excluded.output_usd_per_million,revision=app_llm_pricing.revision+1,updated_by=excluded.updated_by,updated_at=excluded.updated_at').bind(provider,model,input,output,actor,now),actor,'pricing.update',`${provider}/${model}`,{input,output,reason});return{ok:true};
 }
 if(action==='quality') {
  const id=typeof b.id==='string'&&b.id?b.id:randomUUID(),scan=requiredText(b,'scan_id',200),rule=requiredText(b,'rule_id',200),label=requiredText(b,'label',40),rationale=requiredText(b,'rationale',3000),url=requiredText(b,'evidence_url',1000);
  if(!['unconfirmed','confirmed_issue','false_positive','disputed'].includes(label)||!url.startsWith('https://'))throw new OperationError('Choose a review outcome and HTTPS evidence link.');
  const scanRow=await db.prepare('SELECT extension_id,version FROM app_scan_reports WHERE scan_id=?').bind(scan).first<{extension_id:string;version:string}>();if(!scanRow)throw new OperationError('Select a scan present in the scan database.',404);
  const reviewId=randomUUID();
  const statement=b.id?db.prepare('UPDATE app_quality_cases SET label=?,rationale=?,evidence_url=?,last_review_id=?,revision=revision+1,updated_by=?,updated_at=? WHERE id=? AND revision=? AND scan_id=? AND rule_id=?').bind(label,rationale,url,reviewId,actor,now,id,revision(b),scan,rule):db.prepare('INSERT INTO app_quality_cases(id,scan_id,extension_id,release_version,rule_id,label,rationale,evidence_url,last_review_id,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').bind(id,scan,scanRow.extension_id,scanRow.version,rule,label,rationale,url,reviewId,actor,now);
  await auditedMutation(statement,actor,'quality.review',id,{label,reason},db,[db.prepare('INSERT INTO app_quality_reviews(id,case_id,label,rationale,actor_id,occurred_at) SELECT ?,id,label,rationale,updated_by,updated_at FROM app_quality_cases WHERE id=? AND last_review_id=?').bind(reviewId,id,reviewId)]);return{ok:true,id};
 }
 throw new OperationError('Unknown action.',404);
}
