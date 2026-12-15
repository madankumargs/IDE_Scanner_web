import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import BrandMark from "../BrandMark";
import styles from "./EntryShell.module.css";

export default function EntryShell({ children }: { children: React.ReactNode }) {
  return (
    <main className={styles.shell}>
      <svg aria-hidden="true" className={styles.contours} viewBox="0 0 1440 820" preserveAspectRatio="none" fill="none">
        <defs>
          <linearGradient id="entry-ridge">
            <stop stopColor="#689eff" />
            <stop offset=".38" stopColor="#213150" stopOpacity=".1" />
            <stop offset=".62" stopColor="#213150" stopOpacity=".1" />
            <stop offset="1" stopColor="#87baff" />
          </linearGradient>
        </defs>
        <g stroke="url(#entry-ridge)" strokeWidth=".85">
          {Array.from({length: 44}, (_, i) =>
            <path key={i} opacity={0.55 - i * 0.01}
              d={`M-20 ${325+i*10} C180 ${350+i*3} 204 ${710-i*5} 570 ${660+i*5} S1100 ${368+i*12} 1460 ${232+i*5}`} />
          )}
        </g>
      </svg>
      <header className={styles.top}>
        <Link href="/" className={styles.brand}><BrandMark /> GuardRails</Link>
        {process.env.NEXT_PUBLIC_SITE_URL === "https://testui.abscissa.dev" && <small>STAGING</small>}
        <Link href="/" className={styles.back}><ArrowLeft size={15} />Back to site</Link>
      </header>
      <div className={styles.center}>{children}</div>
      <footer className={styles.foot}>
        <span>Abscissa</span>
        <nav aria-label="Legal"><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></nav>
      </footer>
    </main>
  );
}
