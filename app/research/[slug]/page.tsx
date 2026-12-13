import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft, ArrowRight, ShieldCheck } from "lucide-react";
import { getResearch, researchArticles } from "@/lib/research";

const SITE = "https://abscissa.dev";
const SOCIAL_IMAGE = "/opengraph-image";

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return researchArticles.map(({ slug }) => ({ slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const article = getResearch((await params).slug);
  if (!article) return { title: "Research note unavailable", robots: { index: false } };
  const canonical = `/research/${article.slug}`;
  return {
    title: article.title,
    description: article.summary,
    alternates: { canonical },
    openGraph: { type: "article", title: article.title, description: article.summary, url: canonical, images: [SOCIAL_IMAGE] },
  };
}

export default async function ResearchArticlePage({ params }: Props) {
  const article = getResearch((await params).slug);
  if (!article) notFound();
  const canonical = `${SITE}/research/${article.slug}`;
  const publishedAt = new Date(`${article.published} UTC`);
  const schema = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Article",
        headline: article.title,
        description: article.summary,
        url: canonical,
        mainEntityOfPage: canonical,
        image: SITE + SOCIAL_IMAGE,
        author: { "@type": "Organization", name: "Abscissa", url: SITE },
        publisher: { "@type": "Organization", name: "Abscissa", url: SITE, logo: { "@type": "ImageObject", url: `${SITE}/logo-transparent.png` } },
        datePublished: Number.isNaN(publishedAt.getTime()) ? undefined : publishedAt.toISOString().slice(0, 10),
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Home", item: SITE },
          { "@type": "ListItem", position: 2, name: "Research", item: `${SITE}/research` },
          { "@type": "ListItem", position: 3, name: article.title, item: canonical },
        ],
      },
    ],
  };

  return (
    <main className="researchArticle">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }} />
      <Link className="backLink" href="/research"><ArrowLeft /> Research</Link>
      <header>
        <span>{article.category} · {article.published} · {article.reading}</span>
        <h1>{article.title}</h1>
        <p>{article.summary}</p>
      </header>
      <div className="articleLayout">
        <article>
          {article.sections.map((section) => (
            <section key={section.heading}><h2>{section.heading}</h2>{section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}</section>
          ))}
          {article.sources?.length ? (
            <section><h2>Sources</h2><ul className="researchSources">{article.sources.map((source) => (
              <li key={source.href}><a href={source.href} target="_blank" rel="noreferrer">{source.label} <ArrowRight /></a></li>
            ))}</ul></section>
          ) : null}
        </article>
        <aside>
          <ShieldCheck />
          <strong>Evidence-first publication</strong>
          <p>Individual extension conclusions remain tied to exact artifacts.</p>
          <Link href="/registry">Check an extension release <ArrowRight /></Link>
          <Link href="/metrics">Inspect the rule catalog <ArrowRight /></Link>
        </aside>
      </div>
    </main>
  );
}
