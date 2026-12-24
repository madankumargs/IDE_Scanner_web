import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { encodeReportObject, decodeReportObject, stageReportObject } from "./cloudflare-report-object-storage.mjs";

// Deterministic synthetic report, not copied production evidence. The shape
// approximates the current compacted report ceiling of 2,000 file rows and
// four bounded source previews, plus findings, dependencies and provider
// metadata. Hash strings vary so the sample is not merely repeated text.
export function reportStorageFixture(sample) {
  const h = (category, i) => createHash("sha256").update(`${sample}:${category}:${i}`).digest("hex");
  const extension_id = `fixture.extension-${sample}`;
  const files = Array.from({ length: 2000 }, (_, i) => ({
    path: `node_modules/package-${i % 200}/dist/module-${i}.js`,
    sha256: h("file", i), size_bytes: 128 + i * 173, kind: "javascript",
    imports: ["node:fs", "node:path", "node:crypto"].slice(0, i % 3 + 1),
  }));
  const findings = Array.from({ length: 150 }, (_, i) => ({
    finding_id: h("finding", i).slice(0, 24), rule_id: `RULE-${i % 50}`, severity: ["INFO", "LOW", "MEDIUM", "HIGH"][i % 4],
    confidence: (i % 100) / 100, evidence_summary: `Scanner fixture observed API usage and data flow in ${files[i].path}; identity ${h("evidence", i)}.`,
    recommendation: "Review the referenced code path and grant only the permissions required for the intended capability.",
    file_refs: [{ path: files[i].path, line: 10 + i, sha256: files[i].sha256 }],
  }));
  const dependency_inventory = Array.from({ length: 300 }, (_, i) => ({
    name: `dependency-${i}`, version: `1.${i % 20}.0`, ecosystem: "npm", relationship: i % 7 ? "transitive" : "direct",
    integrity: h("dep", i), advisories: [],
  }));
  const details = {
    extension_id, version: "1.0.0", analysis_status: "complete", decision: "review",
    artifact_identity: { extension_id, version: "1.0.0", sha256: h("package", sample), registry: "vs-marketplace", target_platform: "universal" },
    analysis_coverage: { status: "complete", required_providers_complete: true, coverage_percent: 100 },
    artifact_inventory: { files, file_count: files.length }, findings, dependency_inventory,
    manifest: { name: extension_id, activationEvents: ["onStartupFinished"], contribution: "fixture" },
  };
  const previews = Array.from({ length: 4 }, (_, n) => Array.from({ length: 130 }, (_, i) =>
    `const value${i} = "${h(`preview-${n}`, i)}";\n`).join("").slice(0, 8192));
  return { report: JSON.stringify({ metadata: { profile: "deep", scanner_build: h("build", 0).slice(0, 40), scanner_version: "fixture" }, extensions: [details] }), previews };
}
const percentile = (values, p) => [...values].sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length * p) - 1)];
const mean = values => values.reduce((a,b) => a+b, 0) / values.length;
const timeStats = values => ({ p50_ms: Number(percentile(values, .5).toFixed(2)), p95_ms: Number(percentile(values, .95).toFixed(2)) });

export async function benchmarkReportStorage(samples = 40) {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 250) throw new Error("samples must be 1-250");
  const reportRaw=[], reportCompressed=[], previewRaw=[], previewCompressed=[], pointers=[], encodeMs=[], decodeMs=[], stageMs=[];
  let peakRss=process.memoryUsage().rss;
  const start = performance.now();
  for (let n = 0; n < samples; n++) {
    const { report, previews } = reportStorageFixture(n);
    const t0=performance.now();
    const encoded=encodeReportObject(report);
    const previewObjects=previews.map(text => encodeReportObject(JSON.stringify(text)));
    const t1=performance.now();
    if (decodeReportObject(encoded.marker, encoded.body) !== report) throw new Error("Report integrity mismatch");
    for (let i=0;i<previews.length;i++) if (decodeReportObject(previewObjects[i].marker,previewObjects[i].body) !== JSON.stringify(previews[i])) throw new Error("Preview integrity mismatch");
    const t2=performance.now();
    const entries=new Map();
    const bucket={ get:async key=>entries.has(key)?{size:entries.get(key).byteLength,arrayBuffer:async()=>Uint8Array.from(entries.get(key)).buffer}:null,
      put:async(key, body)=>{entries.set(key, body)} };
    const t3=performance.now();
    await stageReportObject(bucket, report);
    for (const preview of previews) await stageReportObject(bucket, JSON.stringify(preview));
    const t4=performance.now();
    encodeMs.push(t1-t0);decodeMs.push(t2-t1);stageMs.push(t4-t3);
    reportRaw.push(encoded.marker.bytes);reportCompressed.push(encoded.body.length);
    previewRaw.push(previewObjects.reduce((sum,p)=>sum+p.marker.bytes,0));
    previewCompressed.push(previewObjects.reduce((sum,p)=>sum+p.body.length,0));
    pointers.push([encoded,...previewObjects].reduce((sum,p)=>sum+Buffer.byteLength(JSON.stringify(p.marker)),0));
    peakRss=Math.max(peakRss,process.memoryUsage().rss);
  }
  const avgRaw=mean(reportRaw)+mean(previewRaw),avgCompressed=mean(reportCompressed)+mean(previewCompressed);
  return {
    fixture:"synthetic 2,000 file rows, 150 varied findings, 300 dependencies, four 8 KiB previews",
    samples, report_raw_bytes_mean:Math.round(mean(reportRaw)), report_gzip_bytes_mean:Math.round(mean(reportCompressed)),
    previews_raw_bytes_mean:Math.round(mean(previewRaw)), previews_gzip_bytes_mean:Math.round(mean(previewCompressed)),
    stored_pointer_json_bytes_mean:Math.round(mean(pointers)),
    total_compression_reduction_pct:Number((100*(1-avgCompressed/avgRaw)).toFixed(2)),
    projected_single_release_10000:{raw_payload_bytes:Math.round(avgRaw*10000),gzip_payload_bytes:Math.round(avgCompressed*10000),d1_pointer_json_bytes:Math.round(mean(pointers)*10000),objects_at_most:50000},
    phase_times:{encode_report_and_previews:timeStats(encodeMs),decode_and_verify:timeStats(decodeMs),stage_and_readback_with_in_memory_bucket:timeStats(stageMs)},
    elapsed_ms:Math.round(performance.now()-start),peak_rss_sampled_bytes:peakRss,
    limitations:"Synthetic Node process measurement, no production samples, no network latency, no Worker CPU guarantee, no D1 row/index/job/event/session overhead, no retention or deduplication savings assumed.",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await benchmarkReportStorage(Number(process.argv[2] || 40)), null, 2));
}
