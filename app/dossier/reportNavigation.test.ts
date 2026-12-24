import CapabilitiesSection from "./CapabilitiesSection";
import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import AlertsSection from "./AlertsSection";
import { reportTarget, visibleOverview } from "./reportNavigation";

it("keeps overview previews distinct from dedicated sections and evidence", () => {
  expect(reportTarget("overview-capabilities")).toMatchObject({ section: "overview", preview: "capabilities" });
  expect(reportTarget("capabilities")).toMatchObject({ section: "capabilities" });
  expect(reportTarget("evidence-2")).toMatchObject({ section: "alerts", evidence: 2 });
  expect(reportTarget("notes")).toMatchObject({ section: "alerts", filter: "notes" });
  expect(reportTarget("evidence--1")).toBeNull();
});
it("highlights only the overview subsection that has reached the reading line", () => {
  expect(visibleOverview(96, 370)).toBe("overview");
  expect(visibleOverview(148, 520)).toBe("overview");
  expect(visibleOverview(75, 350)).toBe("alerts");
  expect(visibleOverview(150, 520, 120)).toBe("overview");
  expect(visibleOverview(50, 370, 120)).toBe("alerts");
  expect(visibleOverview(-280, 112, 120)).toBe("capabilities");
});
const group = { rule:"r", summary:"Action example", severity:"HIGH", count:1, occurrences:1, locations:[], actionability:"review", evidenceClasses:[] };
const props = { actionableGroups:[group], lowGroups:[{...group,summary:"Hardening example"}], contextualGroups:[{...group,summary:"Context example"}] };
it("isolates actionable findings from both types of notes", () => {
  const html = renderToStaticMarkup(createElement(AlertsSection,{...props,filter:"actionable"}));
  expect(html).toContain("Action example");
  expect(html).not.toMatch(/Hardening example|Context example/);
});
it("shows both kinds of notes without suggesting there are no actionable findings", () => {
  const html = renderToStaticMarkup(createElement(AlertsSection,{...props,filter:"notes"}));
  expect(html).toContain("Context example");
  expect(html).toContain("Hardening example");
  expect(html).not.toMatch(/Action example|No findings require review/);
});

it("directs readers from empty capability details to coverage and separately recorded findings", () => {
  const html = renderToStaticMarkup(createElement(CapabilitiesSection,{ capabilities: {} }));
  expect(html).toContain('href="#coverage"');
  expect(html).toContain('href="#alerts"');
});
