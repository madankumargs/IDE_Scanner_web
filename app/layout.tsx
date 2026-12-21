import type { Metadata } from "next";
import Link from "next/link";
import { Analytics } from "@vercel/analytics/next";
import { ArrowUpRight } from "lucide-react";
import AgentPilotNotice from "./AgentPilotNotice";
import SiteNav from "./SiteNav";
import HeaderAccount from "./HeaderAccount";
import BrandMark from "./BrandMark";
import FooterNewsletter from "./FooterNewsletter";
import CookieConsent from "./CookieConsent";
import FeedbackWidget from "./FeedbackWidget";
import FirstPartyAnalytics from "./FirstPartyAnalytics";
import PublicSiteTools from "./PublicSiteTools";
import { socialLinks } from "../lib/socialLinks";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/marck-script/400.css";
import "./globals.css";
import "./guardrails.css";
import "./visual-refresh.css";
import "./design-system.css";
import "./landing.css";
import "./accessibility.css";
import "./product-ui.css";
import "./readability.css";
import "./authority.css";
import "./light-theme.css";
import "./product-spine.css";
import "./brand-experience.css";
import "./release-chrome.css";
import "./site-shell.css";
import "./foundation.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://abscissa.dev"),
  title: {
    default: "VS Code Extension Security | GuardRails by Abscissa",
    template: "%s · GuardRails",
  },
  description:
    "Abscissa helps teams understand what runs in their development environment, review VS Code extensions, and manage updates together.",
  openGraph: {
    type: "website",
    siteName: "GuardRails by Abscissa",
    title: "GuardRails by Abscissa | VS Code extension security and release review",
    description:
      "Search VS Code extensions, compare permissions between versions and track the updates your team approves.",
  },
  twitter: { card: "summary_large_image" },
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const organizationJsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "Organization", name: "Abscissa", url: "https://abscissa.dev", description: "Builder of GuardRails, an independent VS Code extension security product for developers and security teams.", email: "hello@abscissa.dev" },
      { "@type": "SoftwareApplication", name: "GuardRails", alternateName: "Abscissa GuardRails", applicationCategory: "SecurityApplication", operatingSystem: "Web, macOS, Windows, Linux", url: "https://abscissa.dev", description: "A developer security environment for teams to inspect editor extensions, review changes, and manage approvals.", featureList: ["Published VS Code extension-package analysis", "Extension package inspection", "Local CLI inspection", "Release-change monitoring", "Team reviews and decision history", "Read-only MCP integration"] },
    ],
  };
  return (
    <html lang="en" data-scroll-behavior="smooth">
      <body>
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationJsonLd) }} />
        <div className="siteFrame">
          <a className="skipLink" href="#main-content">
            Skip to content
          </a>
          <PublicSiteTools>
          <AgentPilotNotice />
          <header className="siteHeader">
            <div className="headerInner">
              <Link className="wordmark" href="/" aria-label="GuardRails home">
                <BrandMark />
                <div className="headerBrandName"><strong>GuardRails</strong><small data-staging={process.env.NEXT_PUBLIC_SITE_URL === "https://testui.abscissa.dev" || undefined}>{process.env.NEXT_PUBLIC_SITE_URL === "https://testui.abscissa.dev" ? "STAGING" : "by Abscissa"}</small></div>
              </Link>
              <SiteNav />
              <div className="headerCommands">
                <Link className="headerProductCta" href="/registry">
                  Check an extension
                </Link>
                <div className="desktopHeaderAccount"><HeaderAccount /></div>
              </div>
            </div>
          </header>
          </PublicSiteTools>
          <div id="main-content" className="pageContent">
            {children}
          </div>
          <PublicSiteTools>
          <footer className="siteFooter">
            <div className="footerMain">
              <div className="footerLead">
                <Link className="wordmark footerWordmark" href="/">
                  <BrandMark />
                  <strong>GuardRails</strong>
                </Link>
                <h2>
                  Know what runs
                  <br />
                  in your editor.
                </h2>
                <p>
                  See what extensions can access before installation and
                  whenever a new release changes their behavior.
                </p>
                <Link className="footerCta" href="/registry">
                  Check an extension <ArrowUpRight />
                </Link>
                <FooterNewsletter />
              </div>
              <div className="footerLinks">
                <div>
                  <strong>Product</strong>
                  <Link href="/registry">Extension Registry</Link>
                  <Link href="/detections">Recent Detections</Link>
                  <Link href="/monitor">Release Monitoring</Link>
                  <Link href="/workspace">Team Workspace</Link>
                  <Link href="/ide">GuardRails IDE</Link>
                  <Link href="/docs/mcp">MCP for AI assistants</Link>
                  <Link href="/pricing">Pricing</Link>
                  <Link href="/status">Product Status</Link>
                </div>
                <div>
                  <strong>Resources</strong>
                  <Link href="/analyze">Choose an analysis path</Link>
                  <Link href="/cli">Local CLI</Link>
                  <Link href="/research">How analysis works</Link>
                  <Link href="/guides">Extension security guides</Link>
                  <Link href="/vscode-extension-security">Extension security scanner</Link>
                  <Link href="/benchmark">Validation and limits</Link>
                  <Link href="/solutions/developers">For developers</Link>
                  <Link href="/solutions/engineering-teams">For teams</Link>
                </div>
                <div>
                  <strong>Company</strong>
                  <Link href="/about">About GuardRails</Link>
                  <Link href="/about#sarvam-ai">Sarvam AI program</Link>
                  <Link href="/contact">Contact</Link>
                  <Link href="/changelog">Changelog</Link>
                  <Link href="/blog">Journal</Link>
                  <Link href="/faq">FAQ</Link>
                  <Link href="/integrations">Integrations</Link>
                  <Link href="/badge">Publisher Badge</Link>
                  <Link href="/privacy">Privacy policy</Link>
                  <Link href="/terms">Terms of Service</Link>
                  <Link href="/security">Security</Link>
                </div>
              </div>
            </div>
            <div className="footerBottom">
              <span>© GuardRails</span>
              {socialLinks.length > 0 ? (
                <span className="footerSocial">
                  {socialLinks.map((link) => (
                    <a
                      key={link.href}
                      href={link.href}
                      rel="me noopener noreferrer"
                      target="_blank"
                    >
                      {link.label}
                    </a>
                  ))}
                </span>
              ) : null}
              <Link href="/privacy#analytics">Analytics settings</Link>
              <span>
                Extension behavior, before install and after every update.
              </span>
            </div>
          </footer>
          </PublicSiteTools>
        </div>
        <PublicSiteTools>
          <FirstPartyAnalytics />
          <Analytics />
          <CookieConsent />
          <FeedbackWidget />
        </PublicSiteTools>
      </body>
    </html>
  );
}
