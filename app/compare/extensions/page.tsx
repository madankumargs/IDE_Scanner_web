import type { Metadata } from "next";
import { parseComparisonSelections, type ComparisonSelection } from "@/lib/extensionCompare";
import ExtensionCompareClient from "./ExtensionCompareClient";
import { publicCompareConfigured } from "@/lib/publicCompareAvailability";
import Link from "next/link";

export const metadata: Metadata = { title: "Compare extensions | GuardRails", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function ExtensionComparePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!publicCompareConfigured()) return <main><h1>Compare extensions</h1>
    <p role="status">Public comparison is currently unavailable.</p><Link href="/registry">Back to registry</Link></main>;
  const params = await searchParams;
  const values = typeof params.item === "string" ? [params.item] : params.item || [];
  let initial: ComparisonSelection[] = [];
  let error = "";
  if (values.length) {
    try { initial = parseComparisonSelections(values); } catch (cause) { error = cause instanceof Error ? cause.message : "Invalid comparison link."; }
  }
  return <ExtensionCompareClient initial={initial} initialError={error} />;
}
