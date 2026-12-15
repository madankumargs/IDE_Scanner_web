import type { Metadata } from "next";
import SolutionPage from "../SolutionPage";
import { solutions } from "../data";

export const metadata: Metadata = {
  title: "AI agent permissions preview",
  description: solutions.agents.intro,
  alternates: { canonical: "/solutions/ai-agent-security" },
};

export default function Page() {
  return <SolutionPage solution={solutions.agents} />;
}
