import type { Metadata } from "next";
import AuthorityLanding from "@/app/home/AuthorityLanding";

const title = "VS Code Extension Security | GuardRails by Abscissa";
const description = "Check what a VS Code extension release can access before you install it. Search Marketplace and Open VSX reports, compare versions and track updates.";
const canonicalUrl = "https://abscissa.dev/";

export const metadata: Metadata = {
  title: { absolute: title },
  description,
  alternates: { canonical: canonicalUrl },
  openGraph: {
    type: "website",
    siteName: "GuardRails by Abscissa",
    url: canonicalUrl,
    title,
    description,
  },
  twitter: { card: "summary_large_image", title, description },
};

const website = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: "GuardRails by Abscissa",
  alternateName: "GuardRails",
  url: canonicalUrl,
  description,
};

export default function HomePage() {
  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(website).replace(/</g, "\\u003c") }} />
      <AuthorityLanding />
    </>
  );
}
