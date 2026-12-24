import { CONTROL, readBoundedPilotBody } from "./pilot-core.mjs";

/** Testable transport boundary. This handler does not create public routes. */
export function createPilotFetchHandler(manifest) {
  return async (request,env)=>{
    const url=new URL(request.url);
    const control=()=>env.PILOT_OBJECTS.getByName(CONTROL);
    try {
      if(url.pathname==="/stats"&&request.method==="POST")return Response.json(await control().stats());
      if(url.pathname==="/advance"&&request.method==="POST")return Response.json(await control().advance());
      const m=/^\/(put|get)\/(0|[1-9]\d{0,2})$/.exec(url.pathname);
      if(!m)return new Response("not permitted",{status:404});
      const op=m[1],slot=Number(m[2]),entry=manifest.entries[slot];
      if(!entry||request.method!==(op==="put"?"POST":"GET"))return new Response("not permitted",{status:404});
      if(op==="put"){
        let body;
        try{body=await readBoundedPilotBody(request,entry.compressedBytes);}
        catch{return new Response("invalid fixture size",{status:400});}
        return Response.json(await control().perform(slot,op,body));
      }
      const bytes=await control().perform(slot,op,null);
      return new Response(bytes,{headers:{"content-type":"application/octet-stream"}});
    }catch{
      // Do not expose internal errors or retry, including uncertain acknowledgements.
      return new Response("pilot operation stopped",{status:503});
    }
  };
}
