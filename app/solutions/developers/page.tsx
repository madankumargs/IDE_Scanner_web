import type { Metadata } from "next";
import SolutionPage from "../SolutionPage";
import { solutions } from "../data";

export const metadata: Metadata = {
  title: "VS Code extension checks for developers",
  description: solutions.developers.intro,
  alternates: { canonical: "/solutions/developers" },
};

export default function Page() {
  return <SolutionPage solution={solutions.developers} />;
}
