import { MAX_COMPRESSED_BYTES } from "./cloudflare-report-object-storage.mjs";

// The publication workflow is a Node process, not a Worker. It may read
// private object bodies only with an explicitly configured, scoped read token.
// No fallback to a broad account token and no public bucket URLs.
export function configuredReportObjectReader(env = process.env, fetchImpl = fetch) {
  const bucket = env.ABSCISSA_REPORT_OBJECT_BUCKET;
  if (!bucket) return undefined;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_REPORT_OBJECT_READ_TOKEN;
  if (!/^[a-f0-9]{32}$/i.test(account || "") || !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(bucket)
    || !token) throw new Error("Private publication report object reader is not configured.");
  let nextRequest = 0;
  return {
    async get(key) {
      if (!/^reports\/v1\/[a-f0-9]{64}\.json\.gz$/.test(key)) throw new Error("Invalid report object key.");
      const url = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${encodeURIComponent(key)}`;
      // Stay below the global Cloudflare API rate limit even for large cohorts.
      // This is a sequential reader: callers must not parallelize it.
      const remaining = nextRequest - Date.now();
      if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining));
      nextRequest = Date.now() + 300;
      const response = await fetchImpl(url, {
        redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "Accept-Encoding": "identity" },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 404) { await response.body?.cancel(); return null; }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Private report object read failed (HTTP ${response.status}).`);
      }
      const length = response.headers.get("content-length");
      const encoding = response.headers.get("content-encoding");
      if ((encoding && encoding !== "identity") || (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_COMPRESSED_BYTES))) {
        await response.body?.cancel();
        throw new Error("Private report object response exceeded storage bounds or used unexpected encoding.");
      }
      const reader = response.body?.getReader();
      if (!reader) return null;
      const parts = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_COMPRESSED_BYTES) throw new Error("Private report object response exceeded storage bounds.");
          parts.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const body = Buffer.concat(parts, size);
      if (length !== null && Number(length) !== size) throw new Error("Private report object response size mismatch.");
      return { size, arrayBuffer: async () => Uint8Array.from(body).buffer };
    },
  };
}
