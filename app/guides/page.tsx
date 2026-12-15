import type { Metadata } from "next";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { seoGuides } from "@/lib/seoGuides";

const title = "VS Code Extension Security Guides";
const description = "Check a VS Code extension before installation, inspect a VSIX file or build an allowlist for your team.";
export const metadata: Metadata = {
  title, description, alternates: { canonical: "/guides" },
  openGraph: { title, description, url: "/guides", images: ["/opengraph-image"] },
};

export default function GuidesPage() {
  const [first, ...remaining] = seoGuides;
  const schema = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: title,
    itemListElement: seoGuides.map((guide, i) => ({
      "@type": "ListItem", position: i + 1, name: guide.title,
      url: `https://abscissa.dev/guides/${guide.slug}`,
    })),
  };
  return (
    <main className="gr:bg-canvas gr:text-ink gr:font-sans gr:py-14 gr:md:py-20">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
      <div className="gr:w-[89%] gr:max-w-6xl gr:mx-auto">
        <p className="gr:font-mono gr:text-accent gr:text-xs gr:uppercase gr:tracking-wider">Guides / VS Code</p>
        <h1 className="gr:mt-5 gr:mb-12 gr:text-4xl gr:md:text-6xl gr:font-medium gr:tracking-tight">Extension security guides</h1>
        <div className="gr:grid gr:md:grid-cols-[1.25fr_1fr] gr:gap-10 gr:lg:gap-16">
          <article className="gr:rounded-xl gr:bg-panel gr:p-6 gr:lg:p-10">
            <span className="gr:text-accent gr:text-sm">Before you install</span>
            <h2 className="gr:my-5 gr:text-3xl gr:font-medium gr:leading-tight gr:tracking-tight">
              <Link className="gr:text-ink gr:hover:underline" href={`/guides/${first.slug}`}>{first.title}</Link>
            </h2>
            <ol className="gr:grid gr:gap-4 gr:mt-8 gr:pl-5 gr:text-subtle">
              {first.sections.map(([label]) => <li key={label} className="gr:pl-2 gr:marker:text-accent">{label}</li>)}
            </ol>
          </article>
          <div className="gr:grid gr:gap-10 gr:content-center">
            {remaining.map(guide => (
              <article key={guide.slug}>
                <span className="gr:font-mono gr:text-xs gr:text-accent">{guide.sections.length} steps</span>
                <h2 className="gr:my-3 gr:font-medium gr:tracking-tight gr:text-2xl">
                  <Link className="gr:flex gr:gap-4 gr:justify-between gr:text-ink gr:hover:underline" href={`/guides/${guide.slug}`}>
                    {guide.title}<ArrowUpRight aria-hidden className="gr:shrink-0" />
                  </Link>
                </h2>
                <p className="gr:text-subtle gr:leading-relaxed">{guide.description}</p>
              </article>
            ))}
          </div>
        </div>
        <nav aria-label="Extension review tools" className="gr:mt-14 gr:flex gr:gap-7 gr:flex-wrap gr:text-accent">
          <Link href="/registry">Find an extension</Link>
          <Link href="/vscode-extension-security">How scans work</Link>
          <Link href="/research">Read case studies</Link>
        </nav>
      </div>
    </main>
  );
}
