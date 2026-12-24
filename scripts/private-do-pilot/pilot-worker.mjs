import { DurableObject } from "cloudflare:workers";
import { createPilotFetchHandler } from "./pilot-http.mjs";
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
export default { fetch: createPilotFetchHandler(manifest) };
