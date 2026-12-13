import Link from "next/link";
import ReviewRibbon from "./ReviewRibbon";
import ui from "./review.module.css";
import { FileSearch, GitCompareArrows, ShieldCheck } from "lucide-react";
import ExtensionIcon from "@/app/ExtensionIcon";
import ExtensionSearch from "@/app/ExtensionSearch";
import { getPublicInventory, type PublicInventoryItem } from "@/lib/productData";
import { decisionLabel } from "@/lib/dossierPresentation";
import styles from "./authorityLanding.module.css";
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
    <main className={styles.page + " " + ui.home} data-release-home>
      <section className={ui.hero} aria-labelledby="landing-heading">
        <div className={ui.intro}>
          <span className={ui.kicker}>Extension security</span>
          <h1 id="landing-heading">Review <span>VS Code</span> extensions <em>before they run.</em></h1>
          <p>See what an extension can access and what changed since the last release.</p>
          <ExtensionSearch submitLabel="Find extension" placeholder="Extension name or ID" />
        </div>
        <ReviewRibbon reviews={reports} />
      </section>
      <TrustProof />

      <section className={styles.evidenceIntro} aria-labelledby="evidence-heading">
        <div className={styles.demoIntro}>
          <span className={styles.sectionKicker}>Published evidence</span>
          <h2 id="evidence-heading">Inside a release report</h2>
          <p>Review permissions and changes before approving an update.</p>
          <div className={styles.links}>
            <Link href="/registry">Browse the extension registry</Link>
            <Link href="/compare">Compare two releases</Link>
            <Link href="/vscode-extension-security">How the extension scanner works</Link>
          </div>
        </div>
          <aside className={styles.reportExample} aria-label="Public extension report">
            <div className={styles.reportTop}>
              <FileSearch size={17} aria-hidden="true" />
              <span>Published scan</span>
              {review && <span className={styles.reportScanned}>
                {scanDate
                  ? <>Scanned <time dateTime={scanDate.toISOString()}>{scanDate.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" })}</time></>
                  : "Scan date unavailable"}
              </span>}
            </div>
            {review ? <>
              <div className={styles.reportIdentity}>
                <ExtensionIcon iconUrl={review.icon_url} publisher={review.publisher} name={review.display_name} />
                <div>
                  <h2>{review.display_name}</h2>
                  <code>{review.extension_id}@{review.version}</code>
                </div>
              </div>
              <div className={styles.reportFinding}>
                <strong className={styles.outcome} data-decision={review.decision}>
                  {review.decision === "review" ? "Needs review" : decisionLabel(review.decision)}
                </strong>

              </div>
              <div className={styles.reportMeta}>
                <span>Analysis coverage <strong>{review.coverage_percent}%</strong></span>

              </div>
              <div className={styles.reportAction}>
                <Link href={reviewHref}>Read the release report</Link>
              </div>
            </> : <>
              <div className={styles.reportFinding}>
                <h2>Check the version you’re installing.</h2>
                <p>Search the registry to find available reports and scan status for a specific release.</p>
              </div>
              <div className={styles.reportAction}><Link href="/registry">Browse the registry</Link></div>
            </>}
          </aside>
      </section>

      <section className={styles.demoSection} id="how" aria-labelledby="demo-heading">
        <div className={styles.demoIntro}>
          <span className={styles.sectionKicker}>Team workspace</span>
          <h2 id="demo-heading">An approved extension has a new release.</h2>
          <p>Compare the new release with the version you approved. Assign a reviewer and keep the decision next to the evidence.</p>
          <div className={styles.links}>
            <Link href="/workspace">Open the team workspace</Link>
            <Link href="/demos">Watch the product demo</Link>
          </div>
        </div>
        <ReleaseReviewFilm />
      </section>

      <section className={styles.positioning} aria-labelledby="positioning-heading">
        <header className={styles.sectionHeader}>
          <div><h2 id="positioning-heading">From a report to a team decision.</h2></div>
          <p>Keep the version, reviewer, and reason for approval together so the next update has a baseline.</p>
        </header>
        <div className={styles.positioningGrid}>
          <article>
            <FileSearch aria-hidden="true" />
            <h3>Check what it can access</h3>
            <p>Review file access, commands, and network activity for the version you plan to use.</p>
            <Link href={reviewHref}>{review ? "Open a public report" : "Find a public report"}</Link>
          </article>
          <article>
            <ShieldCheck aria-hidden="true" />
            <h3>Save the team’s decision</h3>
            <p>Record an approval, block, or exception with the reviewer and their reason.</p>
            <Link href="/workspace">Open the team workspace</Link>
          </article>
          <article>
            <GitCompareArrows aria-hidden="true" />
            <h3>Review the next update</h3>
            <p>Track new versions and compare their evidence with the one your team reviewed.</p>
            <Link href="/monitor">Explore release monitoring</Link>
          </article>
        </div>
        <div className={styles.positioningRead}>
          <strong>What the scan covers</strong>
          <p>Each report records the checks performed on that package and shows any gaps in coverage.</p>
          <Link href="/research">Inspect the methodology</Link>
        </div>
        <nav className={styles.integrationLinks} aria-label="Connect extension reports to your tools">
          <Link href="/cli">GuardRails CLI</Link>
          <Link href="/badge">Reports, exports, and badges</Link>
          <Link href="/docs/mcp">MCP and API access</Link>
        </nav>
      </section>

      <section className={styles.researchLink} aria-labelledby="research-heading">
        <figure className={ui.history}>
          <figcaption>Historical case study · <time dateTime="2026-09">September 2026</time></figcaption>
          <h3>Nx Console</h3>
          <p><b>18.94.0</b> <span>Separate control</span></p>
          <p><b>18.95.0</b> <span>Blocked · independently verified advisory match</span></p>
          <Link href="/research/nx-console-18-95-0">Read the Nx Console case study</Link>
        </figure>
        <div>
          <span className={styles.sectionKicker}>Case study</span>
          <h2 id="research-heading">How GuardRails investigated Solidity Pro.</h2>
          <p>Read the findings and the limits of what the investigation could establish.</p>
          <Link href="/research/solidity-pro">Read the investigation</Link>
        </div>
      </section>

      <IdeCompatibility />

      <section className={styles.close} aria-labelledby="close-heading">
        <h2 id="close-heading">Start with an extension your team uses.</h2>
        <Link href="/registry">Check an extension</Link>
      </section>
    </main>
  );
}
