import Link from "next/link";
import { AgentLogin } from "@/app/AgentLogin";
import { reportSummary } from "@/app/registry/reportSummary";
import PackageScanner from "./PackageScanner";
import ui from "./review.module.css";
import { ArrowUpRight, ArrowDownRight, Check, CircleAlert, CircleX } from "lucide-react";
import ExtensionIcon from "@/app/ExtensionIcon";
import ExtensionSearch from "@/app/ExtensionSearch";
import { getPublicInventory, type PublicInventoryItem } from "@/lib/productData";
import { decisionLabel } from "@/lib/dossierPresentation";

import IdeCompatibility from "./IdeCompatibility";
import ReleaseReviewFilm from "./ReleaseReviewFilm";
import TrustProof from "./TrustProof";

// A preview must link to a completed scan of the exact displayed package.
export function selectPublicReview(items: PublicInventoryItem[]) {
  const complete = items.filter((item) => item.scan_id && item.extension_id &&
    item.version.trim() && !["latest", "unknown"].includes(item.version.trim().toLowerCase()) &&
    /^[a-f0-9]{64}$/i.test(item.artifact_sha256) && ["allow", "review", "block"].includes(item.decision) &&
    Number.isFinite(item.coverage_percent) && item.coverage_percent >= 0 && item.coverage_percent <= 100);

  return complete.find((item) => item.decision === "review" && item.decision_reason?.trim()) ||
    complete.find((item) => item.decision === "review") ||
    complete.find((item) => item.extension_id === "dbaeumer.vscode-eslint") ||
    complete[0] || null;
}

export function publicReviewHref(item: PublicInventoryItem) {
  return `/extensions/${encodeURIComponent(item.extension_id)}/versions/${encodeURIComponent(item.version)}/scans/${encodeURIComponent(item.scan_id)}`;
}

export default async function AuthorityLanding() {
  const inventory = await getPublicInventory(8);
  const review = selectPublicReview(inventory.items);
  const reports = (review ? [review, ...inventory.items.filter(item => item.scan_id !== review.scan_id && selectPublicReview([item]))] : [])
    .slice(0, 6).map(item => ({
      name: item.display_name?.length <= 30 ? item.display_name : item.extension_id, version: item.version,
      href: publicReviewHref(item), date: item.scanned_at?.slice(0,10) || "",
      decision: item.decision, status: item.decision === "review" ? "Needs review" : decisionLabel(item.decision),
    }));
  const reviewHref = review ? publicReviewHref(review) : "/registry";
  const scanTime = review?.scanned_at ? Date.parse(review.scanned_at) : NaN;
  const scanDate = Number.isFinite(scanTime) ? new Date(scanTime) : null;

  return (
    <main className={ui.home} data-release-home>
      <section className={ui.hero} aria-labelledby="landing-heading">
        <div className={ui.intro}>
          <span className={ui.kicker}><ArrowDownRight size={18} /> VS Code security</span>
          <h1 id="landing-heading">Check extensions <em>before you install.</em></h1>
          <p>See what a VS Code extension can access and what changed in its latest release.</p>
          <ExtensionSearch submitLabel="Find extension" placeholder="Extension name or ID" />
        </div>
        <PackageScanner reviews={reports} />
      </section>
      <TrustProof lastScan={inventory.totals.lastScannedAt} />

      <section className={ui.chapter} aria-labelledby="evidence-heading">
        <div className={ui.head}>
          <span className={ui.index}>01 / Registry</span>
          <h2 id="evidence-heading">Check what it can access</h2>
          <Link href="/registry">Browse the extension registry <ArrowUpRight /></Link>
        </div>
        <div className={ui.browser}>
          <div className={ui.list}>
            {inventory.items.filter(item => selectPublicReview([item])).slice(0,5).map(item =>
              <Link key={item.scan_id} href={publicReviewHref(item)} className={ui.row}>
                <ExtensionIcon iconUrl={item.icon_url} publisher={item.publisher} name={item.display_name} />
                <span>{item.display_name}</span>
                <small>{item.version}</small>
                <b data-state={item.decision}>
                  {item.decision === 'allow' ? <Check/> : item.decision === 'block' ? <CircleX/> : <CircleAlert/>}
                  {item.decision === "review" ? "Needs review" : decisionLabel(item.decision)}
                </b>
              </Link>)}
          </div>
          <aside className={ui.detail} aria-label="Public extension report">
            {review ? <>
              <div>Release report {scanDate && <time dateTime={scanDate.toISOString()}>{scanDate.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })}</time>}</div>
              <h2>{review.display_name}</h2>
              <p>{reportSummary(review.decision_reason) || decisionLabel(review.decision)}</p>
              <Link href={reviewHref}>Read the release report <ArrowUpRight/></Link>
            </> : <Link href="/registry">Find a public report</Link>}
          </aside>
        </div>
        <div className={ui.links}>
          <Link href="/vscode-extension-security">How the extension scanner works</Link>
          <Link href="/research">What the scan covers</Link>
          <Link href="/compare">Compare two releases</Link>
        </div>
      </section>
      <section className={ui.chapter} id="how" aria-labelledby="positioning-heading">
        <div className={ui.head}>
          <span className={ui.index}>02 / Workspace</span>
          <h2 id="positioning-heading">Review the next update</h2>
          <Link href="/workspace">Open the team workspace <ArrowUpRight/></Link>
        </div>
        <div className={ui.team}>
          <ReleaseReviewFilm />
          <div>
            <h3>Save the team’s decision</h3>
            <p>Compare versions, assign a reviewer and record why your team approved or blocked an update.</p>
            <Link href="/monitor">Explore release monitoring <ArrowUpRight/></Link>
            <Link href="/demos">Watch the product demo <ArrowUpRight/></Link>
          </div>
        </div>
      </section>
      <section className={ui.chapter} aria-labelledby="research-heading">
        <div className={ui.caseStudy}>
          <div>
            <span className={ui.index}>03 / Research</span>
            <h2 id="research-heading">Why GuardRails blocked Nx Console 18.95.0</h2>
          </div>
          <figure className={ui.history}>
            <figcaption>Historical case study · <time dateTime="2026-09">September 2026</time></figcaption>
            <h3>Nx Console</h3>
            <p><b>18.94.0</b> <span>Separate control</span></p>
            <p><b>18.95.0</b> <span>Blocked · independently verified advisory match</span></p>
            <Link href="/research/nx-console-18-95-0">Read the Nx Console case study <ArrowUpRight /></Link>
          </figure>
        </div>
        <div className={ui.links}>
          <Link href="/research/solidity-pro">Solidity Pro investigation</Link>
          <Link href="/research">All research</Link>
        </div>
      </section>
      <IdeCompatibility />
      <nav className={ui.links} aria-label="Connect extension reports to your tools">
        <Link href="/cli">GuardRails CLI</Link>
        <Link href="/badge">Reports, exports, and badges</Link>
        <Link href="/docs/mcp">MCP and API access</Link>
        <AgentLogin />
      </nav>
    </main>
  );
}
