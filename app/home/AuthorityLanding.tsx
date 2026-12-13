import Link from "next/link";
import Image from "next/image";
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
  const reviewHref = review ? publicReviewHref(review) : "/registry";
  const scanTime = review?.scanned_at ? Date.parse(review.scanned_at) : NaN;
  const scanDate = Number.isFinite(scanTime) ? new Date(scanTime) : null;

  return (
    <main className={styles.page}>
      <section className={styles.hero} aria-labelledby="landing-heading">
        <div className={styles.heroLayout}>
          <div className={styles.heroCopy}>
            <span className={styles.heroKicker}>VS Code extension security</span>
            <h1 id="landing-heading">See what changed <em>before it runs.</em></h1>
            <p className={styles.heroLead}>
              Find a VS Code extension, read the evidence for its exact release, and decide what your team can run.
            </p>
            <div className={styles.heroSearch}>
              <ExtensionSearch submitLabel="Find extension" placeholder="Extension name or Marketplace URL" />
              <p className={styles.trialHint}>Read public reports without an account.</p>
              <div className={styles.searchExamples} aria-label="Example extension searches">
                <span>Try</span>
                {["GitHub Copilot", "Cline", "ESLint"].map((name) => (
                  <Link key={name} href={`/registry?q=${encodeURIComponent(name)}`}>{name}</Link>
                ))}
              </div>
            </div>
            <div className={styles.heroLinks}>
              <Link className={styles.heroTextLink} href="/compare">Compare two releases</Link>
              <Link className={styles.heroTextLink} href="#how">See the team review workflow</Link>
            </div>
          </div>
          <figure className={styles.packageFigure}>
            <div className={styles.packageVisual}>
              <picture>
                <source media="(max-width: 760px)" srcSet="/brand/package-comparison-mobile.webp" />
                <Image
                  src="/brand/package-comparison.webp"
                  width={1200}
                  height={840}
                  alt="Illustration of two layered extension packages"
                  unoptimized
                  loading="eager"
                  fetchPriority="high"
                />
              </picture>
            </div>
            <figcaption className={styles.packageCaption}>
              <div className={styles.packageCase}>
                <strong>Nx Console</strong>
                <small>Historical case study · <time dateTime="2026-09">September 2026</time></small>
              </div>
              <span><b>18.94.0</b><small>Separate control</small></span>
              <span><b><i aria-hidden="true" /> 18.95.0</b><small>Blocked · independently verified advisory match</small></span>
              <div className={styles.packageCaseAction}>
                <Link className={styles.heroTextLink} href="/research/nx-console-18-95-0">Read the Nx Console case study</Link>
              </div>
            </figcaption>
          </figure>
        </div>
      </section>

      <section className={styles.evidenceIntro} aria-labelledby="evidence-heading">
        <div className={styles.demoIntro}>
          <span className={styles.sectionKicker}>Published evidence</span>
          <h2 id="evidence-heading">Inspect the release, then decide.</h2>
          <p>A real GuardRails report shows what was inspected and what needs a closer look. Its findings stay attached to the version and package hash.</p>
          <div className={styles.links}>
            <Link href="/registry">Browse the extension registry</Link>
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
                <p>{review.decision_reason?.trim() || "Open this release’s report to see the evidence behind the result."}</p>
              </div>
              <div className={styles.reportMeta}>
                <span>Analysis coverage <strong>{review.coverage_percent}%</strong></span>
                <details>
                  <summary>Artifact details</summary>
                  <p>Package SHA-256</p>
                  <code>{review.artifact_sha256}</code>
                </details>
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
        <div className={styles.researchArt} aria-hidden="true">
          <Image src="/brand/package-evidence.webp" width={690} height={630} alt="" unoptimized />
        </div>
        <div>
          <span className={styles.sectionKicker}>Case study</span>
          <h2 id="research-heading">How GuardRails investigated Solidity Pro.</h2>
          <p>Read the findings and the limits of what the investigation could establish.</p>
          <Link href="/research/solidity-pro">Read the investigation</Link>
        </div>
      </section>

      <TrustProof />
      <IdeCompatibility />

      <section className={styles.close} aria-labelledby="close-heading">
        <h2 id="close-heading">Start with an extension your team uses.</h2>
        <Link href="/registry">Check an extension</Link>
      </section>
    </main>
  );
}
