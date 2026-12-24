import "server-only";

import { authenticated } from "@/lib/auth";
import { cloudflarePrivateAvailable, getCloudflareAuthorizedScanProduct, getCloudflareAuthorizedVersionProduct } from "@/lib/cloudflareDeepScan";
import { parseCookies } from "@/lib/cloudflarePrivate";
import { getPublishedVersionScanProduct, getVersionProduct, getVersionScanProduct } from "@/lib/productData";
import { serverDb } from "@/lib/supabaseServer";
import { runtimeSupabase } from "@/lib/supabaseRuntime";

/** Use the immutable report's access rules for export and comparison too. */
export async function requestScanEvidence(request: Request) {
  const cloudflare = cloudflarePrivateAvailable();
  const session = await authenticated(request).catch(() => null);
  let guestTrialToken = "";
  try { guestTrialToken = parseCookies(request.headers.get("cookie") || "").gr_trial || ""; } catch { /* Invalid cookies grant no access. */ }
  if (!session?.user?.id) {
    return Object.assign(async (id: string, version: string, scanId?: string) => {
      // A guest gets only its token-bound scan, or the same public evidence
      // available to every visitor. A failed token never opens another owner.
      if (cloudflare && guestTrialToken) {
        const owned = scanId
          ? await getCloudflareAuthorizedScanProduct(id, version, scanId, undefined, guestTrialToken)
          : await getCloudflareAuthorizedVersionProduct(id, version, undefined, guestTrialToken);
        if (owned) return owned;
      }
      return getPublishedVersionScanProduct(id, version, scanId);
    }, { signedIn: false });
  }
  const client = session.db || (cloudflare ? runtimeSupabase() : await serverDb().catch(() => null));
  const userId = session.provider === "cloudflare" ? session.user.id : undefined;
  return Object.assign(async (id: string, version: string, scanId?: string) => {
    const options = { skipCloudflareCatalog: true, authorizedUserId: userId, guestTrialToken };
    if (scanId) {
      const ownedOrCurrent = await getVersionScanProduct(id, version, scanId, client || undefined, options);
      return ownedOrCurrent || getPublishedVersionScanProduct(id, version, scanId);
    }
    if (cloudflare && (userId || guestTrialToken)) {
      const owned = await getCloudflareAuthorizedVersionProduct(id, version, userId, guestTrialToken);
      if (owned) return owned;
    }
    const summary = await getVersionProduct(id, version, client || undefined);
    const scan = summary?.scan as Record<string, unknown> | null | undefined;
    // A version summary deliberately omits findings/files. Consumers here
    // require full normalized evidence from its authorized immutable scan.
    return scan?.id
      ? getVersionScanProduct(id, version, String(scan.id), client || undefined, options)
      : summary;
  }, { signedIn: true });
}
