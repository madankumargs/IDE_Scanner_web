import type { Metadata } from "next";
import SolutionPage from "../SolutionPage";
import { solutions } from "../data";

export const metadata: Metadata = {
  title: "Extension review for security teams",
  description: solutions.security.intro,
  alternates: { canonical: "/solutions/security-teams" },
};

export default function Page() {
  return <SolutionPage solution={solutions.security} />;
}
