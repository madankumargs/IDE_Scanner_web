import { NextResponse } from "next/server";
import { getPublicVersionSummary } from "@/lib/productData";

export const dynamic = "force-dynamic";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const product = await getPublicVersionSummary(decodeURIComponent(id));
  return product ? NextResponse.json({ versions: product.versions }) : NextResponse.json({ error: "Extension not found." }, { status: 404 });
}
