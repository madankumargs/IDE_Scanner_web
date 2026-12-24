import { DurableObject } from "cloudflare:workers";
import manifestData from "./pilot-manifest.mjs";
import { CONTROL, validateManifest, createPilotShard, createPilotController } from "./pilot-core.mjs";
const manifest=validateManifest(manifestData);
export class PilotObject extends DurableObject {
  constructor(ctx,env) {
    super(ctx,env);
    this.control=ctx.id.name===CONTROL?createPilotController(ctx.storage,env.PILOT_OBJECTS,manifest):null;
    this.shard=this.control?null:createPilotShard(ctx.storage,ctx.id.name,manifest);
  }
  async perform(slot,op,body){if(!this.control)throw Error("invalid controller");return this.control.perform(slot,op,body);}
  async stats(){if(!this.control)throw Error("invalid controller");return this.control.stats();}
  async advance(){if(!this.control)throw Error("invalid controller");return this.control.advance();}
  async putExact(slot,body){if(!this.shard)throw Error("invalid shard");return this.shard.putExact(slot,body);}
  async getExact(slot){if(!this.shard)throw Error("invalid shard");return this.shard.getExact(slot);}
  async capacity(){if(!this.shard)throw Error("invalid shard");return this.shard.capacity();}
}
export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    const control=env.PILOT_OBJECTS.getByName(CONTROL);
    // Only reachable by operator's remote service binding. No public route,
    // no secrets, arbitrary keys, external URLs or production resource.
    try {
      if(url.pathname==="/stats"&&request.method==="POST")return Response.json(await control.stats());
      if(url.pathname==="/advance"&&request.method==="POST")return Response.json(await control.advance());
      const m=/^\/(put|get)\/(0|[1-9]\d{0,2})$/.exec(url.pathname);
      if(!m)return new Response("not permitted",{status:404});
      const op=m[1],slot=Number(m[2]),entry=manifest.entries[slot];
      if(!entry||request.method!==(op==="put"?"POST":"GET"))return new Response("not permitted",{status:404});
      if(op==="put"){
        const size=Number(request.headers.get("content-length"));
        if(size!==entry.compressedBytes)return new Response("invalid fixture size",{status:400});
        const body=await request.arrayBuffer();
        return Response.json(await control.perform(slot,op,body));
      }
      const bytes=await control.perform(slot,op,null);
      return new Response(bytes,{headers:{"content-type":"application/octet-stream"}});
    }catch{
      // Exact internal failure not sent as an untrusted response, no retry.
      return new Response("pilot operation stopped",{status:503});
    }
  }
};
