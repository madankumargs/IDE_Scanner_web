// Public activation requires an approved hosted limiter and account-wide daily
// reservation service. Neither is provisioned by this change.
export const dynamic = "force-dynamic";

export async function POST() {
  return Response.json({ error: "Public lookup is unavailable." }, {
    status: 404, headers: { "Cache-Control": "no-store" },
  });
}
