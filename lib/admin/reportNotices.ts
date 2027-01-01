import 'server-only';
import { publishedReportCorrection } from '@/lib/publishedReportCorrections';
import { projectPublicAssessment } from '@/lib/publicAssessment';
import { privateDb } from '@/lib/cloudflarePrivate';
import { auditedMutation, OperationError, requiredText, revision } from './mutations';
export type ReportNotice = {scan_id:string;extension_id:string;version:string;artifact_sha256:string;state:string;public_note:string;revision:number;updated_at:string;reference_url?:string};
export async function reportNotice(scanId:string):Promise<ReportNotice|null> {
 return privateDb().prepare('SELECT scan_id,extension_id,version,artifact_sha256,state,public_note,revision,updated_at FROM app_report_notices WHERE scan_id=?').bind(scanId).first<ReportNotice>();
}
export async function attachReportNotice(product:Record<string,unknown>|null):Promise<Record<string,unknown>|null> {
 if(!product?.scan||typeof product.scan!=='object')return product;
 const scan=product.scan as Record<string,unknown>;
 const scanId=String(scan.id||'');
 let notice: ReportNotice | null=null, available=Boolean(scanId);
 if(scanId&&!publishedReportCorrection(scanId)) {
  try{notice=await reportNotice(scanId);} catch{available=false;}
 }
 const projection=projectPublicAssessment({scan_id:scanId,extension_id:String(scan.extension_id||''),
  version:String(scan.version||''),artifact_sha256:String(scan.artifact_sha256||'')},notice,available);
 return {...product,scan:{...scan,report_notice:projection.report_notice,
  report_notice_availability:projection.report_notice_availability,assessment_current:projection.assessment_current}};
}

// Gate decisions need only current exact notice identity/state. Avoid loading
// public_note or any other content in bulk policy checks; SQL caps UTF-8 bytes
// before returning fields. A malformed row remains a blocking notice.
export async function attachGateReportNotice(product:Record<string,unknown>):Promise<Record<string,unknown>> {
 const scan=product.scan as Record<string,unknown>,scanId=String(scan.id||'');
 const correction=publishedReportCorrection(scanId);
 if(correction)return{...product,scan:{...scan,report_notice:{scan_id:correction.scan_id,extension_id:correction.extension_id,version:correction.version,artifact_sha256:correction.artifact_sha256,state:correction.state},report_notice_availability:'available',assessment_current:false}};
 try{
   const notice=await privateDb().prepare(`SELECT
     CASE WHEN length(CAST(scan_id AS BLOB))<=128 THEN scan_id ELSE NULL END AS scan_id,
     CASE WHEN length(CAST(extension_id AS BLOB))<=256 THEN extension_id ELSE NULL END AS extension_id,
     CASE WHEN length(CAST(version AS BLOB))<=64 THEN version ELSE NULL END AS version,
     CASE WHEN length(CAST(artifact_sha256 AS BLOB))<=64 THEN artifact_sha256 ELSE NULL END AS artifact_sha256,
     CASE WHEN length(CAST(state AS BLOB))<=32 THEN state ELSE NULL END AS state
     FROM app_report_notices WHERE scan_id=? LIMIT 1`).bind(scanId).first<Record<string,unknown>>();
   return{...product,scan:{...scan,report_notice:notice,report_notice_availability:'available',assessment_current:!notice||notice.state==='resolved'}};
 } catch{return{...product,scan:{...scan,report_notice_availability:'unavailable'}};}
}
export async function saveNotice(b:Record<string,unknown>,actor:string,identity:{id:string;extension_id:string;version:string;artifact_sha256:string}) {
 const state=requiredText(b,'state',40),note=requiredText(b,'public_note',2500),reason=requiredText(b,'reason',1000),now=new Date().toISOString();
 if(!['under_review','corrected','withdrawn','resolved'].includes(state))throw new OperationError('Invalid notice state.');
 const old=await reportNotice(identity.id),db=privateDb();
 if(old) await auditedMutation(db.prepare('UPDATE app_report_notices SET state=?,public_note=?,revision=revision+1,updated_by=?,updated_at=? WHERE scan_id=? AND revision=?').bind(state,note,actor,now,identity.id,revision(b)),actor,'report.notice',identity.id,{state,reason});
 else await auditedMutation(db.prepare('INSERT INTO app_report_notices(scan_id,extension_id,version,artifact_sha256,state,public_note,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?)').bind(identity.id,identity.extension_id,identity.version,identity.artifact_sha256,state,note,actor,now),actor,'report.notice',identity.id,{state,reason});
 return{ok:true};
}
