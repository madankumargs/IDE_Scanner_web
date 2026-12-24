import { compactPublicCoverage } from "../lib/publicReportEvidence.mjs";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { validateRegistrySnapshot } from "./import-public-registry-d1.mjs";

// Only the public, attested mirror is an input. Never derive assets from D1 user reports.
export function buildRegistryAssets(snapshot, output) {
  validateRegistrySnapshot(snapshot);
  const { products, ...index } = snapshot;
  const publication = index.inventory.publication;
  const digest = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex").slice(0,16);
  const members = new Map(index.inventory.items.map(item => [item.scan_id, item]));
  const put = (name, value) => {
    const target = path.join(output,name+".json");
    fs.mkdirSync(path.dirname(target),{recursive:true});
    fs.writeFileSync(target, JSON.stringify(value));
  };
  put("index", {...index, products:{}});
  let largest=0;
  for(const [key, product] of Object.entries(products)){
    const id=key.toLowerCase();
    if(!/^[a-z0-9_-]+[.][a-z0-9_.-]+$/.test(id) || product.extension.id.toLowerCase()!==id) throw Error("Invalid public extension ID");
    for(const {scan,version} of product.scans) {
      const item=members.get(scan.id);
      if(!item || item.extension_id.toLowerCase()!==id || item.version!==version || scan.version!==version || item.artifact_sha256!==scan.artifact_sha256) throw Error("Invalid release membership: "+id);
    }
    const wrap=value=>({publication,digest,product:value});
    put("product/"+id,wrap(product));
    // These lists are for the full report and downloads. Summary pages only need decision and access data.
    const summary=wrap({...product,scans:product.scans.map(({version,scan})=>{
      const fields={...scan};
      for(const name of ["artifact_inventory","analysis_coverage","provider_coverage","evidence","manifest","baseline_diff","dependencies"]) delete fields[name];
      fields.analysis_coverage = compactPublicCoverage(scan);
      return {version,scan:fields,findings:[],files:[],dependencies:[]};
    })});
    largest=Math.max(largest,Buffer.byteLength(JSON.stringify(summary)));
    put("summary/"+id,summary);
  }
  return {products:Object.keys(products).length,largest};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.env.CLOUDFLARE_BUILD==="1") {
  console.log("Public registry assets", buildRegistryAssets(JSON.parse(fs.readFileSync("public/registry-snapshot.json","utf8")), "public/_registry"));
}
