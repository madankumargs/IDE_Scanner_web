import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { reportStorageFixture } from "./benchmark-report-object-storage.mjs";
import { encodeReportObject, readReportObject, stageReportObject } from "./cloudflare-report-object-storage.mjs";
import {
  DURABLE_REPORT_SHARD_COUNT, DURABLE_REPORT_SHARD_PAYLOAD_CAP, DURABLE_REPORT_SHARD_PHYSICAL_CAP, DURABLE_REPORT_SHARD_OBJECT_CAP,
} from "./durable-report-object-storage.mjs";
import { createSqliteDurableArchiveFixture } from "./durable-report-object-storage.fixture.mjs";

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const percentile = (values, p) => [...values].sort((a,b) => a-b)[Math.max(0, Math.ceil(values.length*p)-1)];
const times = values => ({ p50_ms: Number(percentile(values,.5).toFixed(2)), p95_ms: Number(percentile(values,.95).toFixed(2)), max_ms: Number(Math.max(...values).toFixed(2)) });
const snapshot = fixture => ({ ...fixture.metrics });
const difference = (after, before) => Object.fromEntries(Object.keys(after).map(key => [key, after[key]-before[key]]));

/** The same heavy synthetic report fixture used by the existing R2 codec
 * benchmark. Actual SQLite page allocation is measured; no remote usage,
 * credentials, customer reports or live Workers are involved. */
export async function benchmarkDurableArchive(samples = 100) {
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 250) throw new Error("samples must be 1-250");
  const fixture = createSqliteDurableArchiveFixture();
  const stageTimes=[], readTimes=[], encodeTimes=[], compressed=[], raw=[];
  let peakRss=process.memoryUsage().rss;
  const started=performance.now();
  try {
    // Measure a staged write wave, then verify the full set through the
    // existing object reader; no actual D1 pointer or report is committed.
    const references=[];
    for(let index=0;index<samples;index++){
      const payload=reportStorageFixture(index);
      const values=[payload.report,...payload.previews.map(preview=>JSON.stringify(preview))];
      const beforeEncode=performance.now();
      const encoded=values.map(value=>encodeReportObject(value));
      encodeTimes.push(performance.now()-beforeEncode);
      raw.push(encoded.reduce((sum,item)=>sum+item.marker.bytes,0));
      compressed.push(encoded.reduce((sum,item)=>sum+item.body.length,0));
      const beforeStage=performance.now();
      const markers=[];
      for(const value of values)markers.push(await stageReportObject(fixture.bucket,value));
      stageTimes.push(performance.now()-beforeStage);
      references.push({index,markers});
      peakRss=Math.max(peakRss,process.memoryUsage().rss);
    }
    const writeOperations=snapshot(fixture);
    for(const {index,markers} of references){
      const payload=reportStorageFixture(index);
      const expected=[payload.report,...payload.previews.map(preview=>JSON.stringify(preview))];
      const beforeRead=performance.now();
      for(let item=0;item<markers.length;item++){
        if(await readReportObject(fixture.bucket,markers[item])!==expected[item])throw new Error("Durable shard read-back mismatch.");
      }
      readTimes.push(performance.now()-beforeRead);
      peakRss=Math.max(peakRss,process.memoryUsage().rss);
    }
    const readOperations=difference(snapshot(fixture),writeOperations);
    const shards=[...fixture.shards.entries()].map(([name,value])=>({name,...value.archive.capacity(),
      chunkRows:Number(value.db.prepare("SELECT COUNT(*) AS n FROM report_object_chunks").get().n)}));
    const payloadBytes=shards.reduce((sum,shard)=>sum+shard.payloadBytes,0);
    const physicalBytes=shards.reduce((sum,shard)=>sum+shard.physicalBytes,0);
    const objectCount=shards.reduce((sum,shard)=>sum+shard.objectCount,0);
    const maxObservedShard=Math.max(...shards.map(shard=>shard.physicalBytes));
    const scale=10000/samples;
    // This is a sample-based projection, not an actual 10k duplicate data
    // insert or cloud billing measurement. No future retention assumption.
    return {
      fixture:"Existing deterministic 2000 file rows/150 varied findings/300 dependencies/four 8 KiB previews",
      samples, objectCount, rawBytesMean:Math.round(mean(raw)), compressedBytesMean:Math.round(mean(compressed)),
      measuredCompressedPayloadBytes:payloadBytes, measuredSQLitePhysicalBytes:physicalBytes,
      measuredSQLiteOverheadPct:Number((100*(physicalBytes/payloadBytes-1)).toFixed(2)),
      shards, highestMeasuredShardPhysicalBytes:maxObservedShard,
      guardrails:{shards:DURABLE_REPORT_SHARD_COUNT,logicalPerShardBytes:DURABLE_REPORT_SHARD_PAYLOAD_CAP,physicalPerShardBytes:DURABLE_REPORT_SHARD_PHYSICAL_CAP,objectsPerShard:DURABLE_REPORT_SHARD_OBJECT_CAP,
        aggregatePhysicalGuardrailBytes:DURABLE_REPORT_SHARD_COUNT*DURABLE_REPORT_SHARD_PHYSICAL_CAP},
      projectedSingleRelease10000:{
        gzipPayloadBytes:Math.round(payloadBytes*scale),sqlitePhysicalBytes:Math.round(physicalBytes*scale),
        scaledWorstSampleShardBytes:Math.round(maxObservedShard*scale),
        objects:Math.round(objectCount*scale),writeWaveRpcRequests:Math.round(writeOperations.rpcRequests*scale),
        readWaveRpcRequests:Math.round(readOperations.rpcRequests*scale),
        logicalFixtureRowsChanged:Math.round((writeOperations.rowsChanged-shards.length)*scale)+shards.length,
      },
      writeOperations,readOperations,
      localNodeTimings:{encodeFiveObjects:times(encodeTimes),stageFiveObjectsThroughLocalSqlite:times(stageTimes),readAndVerifyFiveObjects:times(readTimes)},
      elapsedMs:Math.round(performance.now()-started),peakRssSampledBytes:peakRss,
      limitations:"Synthetic Node/SQLite measurements, not Workerd CPU, DO billed rows, real network, production traffic or historical retention. Fixture rowsChanged counts logical SQL changed rows only; account quotas still require measured staging headroom.",
    };
  }finally{fixture.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)console.log(JSON.stringify(await benchmarkDurableArchive(Number(process.argv[2]||100)),null,2));
