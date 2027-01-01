export const dynamic = "force-dynamic";

// Publication work remains disabled until an atomic daily quota is approved and verified.
export async function GET() {
  return Response.json({ error: "Public comparison is currently unavailable." }, {
    status: 503, headers: { "Cache-Control": "no-store" },
  });
}
