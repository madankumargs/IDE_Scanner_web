import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowUpRight, Bookmark, LogOut } from "lucide-react";
import { researchArticles } from "@/lib/research";
import PageTitle from "./views/PageTitle";
import styles from "./agentWorkspace.module.css";

export default function AgentWorkspace({ saved, expires, readOnly }: { saved: string[]; expires?: number; readOnly?: boolean }) {
  useEffect(() => {
    if (!expires || !Number.isFinite(expires)) return;
    const timeout = window.setTimeout(() => window.location.reload(), Math.min(1801000, Math.max(30000, expires - Date.now() + 1000)));
    return () => window.clearTimeout(timeout);
  }, [expires]);
  const [onlySaved, setOnlySaved] = useState(false);
  const selected = new Set(saved);
  const articles = researchArticles.filter(article => !onlySaved || selected.has(article.slug));
  return (
    <main className={styles.workspace} data-agent-session="active">
      <header className={styles.bar}>
        <Link prefetch={false} href="/">GuardRails</Link>
        <Link prefetch={false} href="/registry">Registry</Link>
        <form action="/auth/agent/logout" method="post">
          <button><LogOut size={15} aria-hidden />Sign out</button>
        </form>
      </header>
      <section aria-label="Agent workspace">
        <PageTitle eyebrow="Workspace / Agent" title="Investigations"
          copy={readOnly ? "Read-only access to public investigations." : "Review public research and save investigations to this agent’s account. Team data and private scans are unavailable."} />
        {expires && <p data-agent-expiry="">Session expires at <time dateTime={new Date(expires).toISOString()}>{new Date(expires).toLocaleTimeString()}</time> · {readOnly ? "Read only" : "Save and remove public investigations"}</p>}
        <div className={styles.filter}>
          <button aria-pressed={!onlySaved} onClick={() => setOnlySaved(false)}>All research</button>
          <button aria-pressed={onlySaved} onClick={() => setOnlySaved(true)}>Saved</button>
          <span role="status">{selected.size} saved</span>
        </div>
        {!articles.length && <p>No saved investigations. Select All research to find one.</p>}
        {articles.map(({ slug, title, published, category }) => {
          const active = selected.has(slug);
          const action = active ? "remove" : "save";
          return (
            <article key={slug}>
              <div>
                <small>{category} · {published}</small>
                <h2><Link prefetch={false} href={"/research/" + slug}>{title} <ArrowUpRight size={15} aria-hidden /></Link></h2>
              </div>
              {!readOnly && <form action={"/auth/agent/" + action + "/" + slug} method="post">
                <button aria-label={(active ? "Remove " : "Save ") + title}>
                  <Bookmark size={15} aria-hidden fill={active ? "currentColor" : "none"} />
                  {active ? "Remove" : "Save"}
                </button>
              </form>}
            </article>
          );
        })}
      </section>
    </main>
  );
}
