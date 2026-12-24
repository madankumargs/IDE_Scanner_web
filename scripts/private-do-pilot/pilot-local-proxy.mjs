// Local-only Wrangler dev caller; never deploy this script.
export default {fetch(request,env){return env.PILOT.fetch(request);}};
