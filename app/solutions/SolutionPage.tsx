import Link from "next/link";
import { ArrowRight } from "lucide-react";

export type Solution = {
  eyebrow: string;
  title: string;
  emphasis: string;
  intro: string;
  promise: string;
  outcomes: Array<{ title: string; detail: string }>;
  steps: Array<{ title: string; detail: string }>;
  cta: string;
  href: string;
  callCta?: string;
};

export default function SolutionPage({ solution }: { solution: Solution }) {
  return (
    <main className="gr:bg-canvas gr:text-ink gr:font-sans">
      <div className="gr:mx-auto gr:w-[89%] gr:max-w-6xl gr:py-14 gr:lg:py-24">
        <div className="gr:grid gr:items-start gr:gap-12 gr:lg:gap-20 gr:lg:grid-cols-[1.15fr_1fr]">
          <header>
            <p className="gr:text-accent gr:text-sm gr:font-mono">{solution.eyebrow}</p>
            <h1 className="gr:my-6 gr:text-4xl gr:sm:text-5xl gr:lg:text-6xl gr:font-medium gr:tracking-tight gr:leading-[1.06]">
              {solution.title} <span className="gr:text-subtle">{solution.emphasis}</span>
            </h1>
            <p className="gr:text-lg gr:leading-relaxed gr:text-subtle gr:max-w-lg">{solution.intro}</p>
            <div className="gr:mt-8 gr:flex gr:gap-6 gr:flex-wrap gr:items-center">
              <Link className="gr:inline-flex gr:items-center gr:gap-3 gr:bg-ink gr:text-canvas gr:rounded-lg gr:px-5 gr:py-3 gr:font-semibold gr:text-sm gr:hover:bg-accent" href={solution.href}>
                {solution.cta}<ArrowRight size={16} aria-hidden />
              </Link>
              {solution.callCta && <a className="gr:text-accent" href="mailto:hello@abscissa.dev?subject=Intro%20call%20(20%20min)">{solution.callCta}</a>}
            </div>
          </header>
          <section className="gr:bg-panel gr:rounded-xl gr:p-7 gr:md:p-10">
            <h2 className="gr:text-xl gr:font-medium gr:mt-0 gr:mb-7">{solution.promise}</h2>
            <ol className="gr:m-0 gr:p-0 gr:list-none gr:grid gr:gap-7">
              {solution.steps.map((step,i) => (
                <li className="gr:flex gr:items-start gr:gap-5" key={step.title}>
                  <span className="gr:font-mono gr:text-accent gr:text-sm gr:pt-1">0{i+1}</span>
                  <div><strong className="gr:font-medium">{step.title}</strong><p className="gr:mt-1 gr:mb-0 gr:text-subtle gr:text-sm gr:leading-relaxed">{step.detail}</p></div>
                </li>
              ))}
            </ol>
          </section>
        </div>
        <section aria-label="Review details" className="gr:mt-16 gr:lg:mt-24 gr:grid gr:gap-10 gr:md:grid-cols-3">
          {solution.outcomes.map(({ title, detail }) => (
            <article key={title}>
              <h2 className="gr:mt-0 gr:mb-3 gr:text-xl gr:font-medium">{title}</h2>
              <p className="gr:text-subtle gr:leading-relaxed">{detail}</p>
            </article>
          ))}
        </section>
      </div>
    </main>
  );
}
