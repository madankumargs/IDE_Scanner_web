import type { Metadata } from "next";
import SolutionPage from "../SolutionPage";
import { solutions } from "../data";

export const metadata: Metadata = {
  title: "Extension update reviews for engineering teams",
  description: solutions.teams.intro,
  alternates: { canonical: "/solutions/engineering-teams" },
};

export default function Page() {
  return <SolutionPage solution={solutions.teams} />;
}
