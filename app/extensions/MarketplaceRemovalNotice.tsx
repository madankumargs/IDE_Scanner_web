import Link from "next/link";
import { findMarketplaceRemovalHistory, removalSource } from "@/lib/marketplaceRemovals";
import ui from "./release.module.css";

export default function MarketplaceRemovalNotice({ id, registry }: { id: string; registry?: string | null }) {
  const events = findMarketplaceRemovalHistory(id, registry);
  const latest = events[0];
  if (!latest) return null;
  const historyPath = `/registry/removed?q=${encodeURIComponent(latest.id)}`;
  return (
    <aside className={ui.context} aria-label="VS Marketplace removal history">
      <p><strong>VS Marketplace removal history</strong></p>
      <p>Microsoft recorded a listing removal on <time dateTime={latest.date}>{latest.date}</time> for {latest.reason}.
        This is a historical marketplace event, not a GuardRails scan verdict. The source does not identify affected versions or establish whether the listing is currently available.</p>
      <p><Link href={historyPath}>View removal history</Link> · <a href={removalSource}>Microsoft’s removal log</a></p>
    </aside>
  );
}
