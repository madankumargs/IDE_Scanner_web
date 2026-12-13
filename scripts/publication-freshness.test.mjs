import { expect, it } from "vitest";
import { activeCohortIsFresh, publicationFreshSince } from "./publication-freshness.mjs";

const now = Date.parse("2026-12-13T10:00:00.000Z");
const cutoff = "2026-12-12T10:00:00.000Z";
const build = "a".repeat(40);

it("requires a canonical UTC cutoff no older than 30 hours", () => {
  expect(publicationFreshSince("", now)).toBeNull();
  expect(publicationFreshSince(cutoff, now)).toBe(cutoff);
  expect(() => publicationFreshSince("2026-12-11T10:00:00.000Z", now)).toThrow();
  expect(() => publicationFreshSince("2026-12-14T10:00:00.000Z", now)).toThrow();
  expect(() => publicationFreshSince("2026-11-31T10:00:00.000Z", now)).toThrow();
});

it("reuses a matching active build only when every report is recent", () => {
  const cohort = { scanner_build: build, expected_reports: 250, report_count_at_activation: 250, dated_reports: 250,
    oldest_scan_at: cutoff, newest_scan_at: cutoff };
  expect(activeCohortIsFresh(cohort, build, 250, cutoff)).toBe(true);
  expect(activeCohortIsFresh({ ...cohort, oldest_scan_at: "2026-09-30T15:10:30.631Z" }, build, 250, cutoff)).toBe(false);
  expect(activeCohortIsFresh({ ...cohort, dated_reports: 249 }, build, 250, cutoff)).toBe(false);
  expect(activeCohortIsFresh({ ...cohort, newest_scan_at: "2999-01-01T00:00:00.000Z" }, build, 250, cutoff)).toBe(false);
});
