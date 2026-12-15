import { expect, it } from "vitest";
import { reportAction } from "./reportAction";

it.each([
  ["review", 2, 1, "#alerts"],
  ["review", 0, 1, "#capabilities"],
  ["block", 0, 0, "#coverage"],
  ["incomplete", 0, 8, "#coverage"],
  ["failed", 0, 0, "#coverage"],
  ["allow", 0, 1, "#report-workflow"],
] as const)("routes %s with %i findings and %i access categories to %s",
  (decision, actionableCount, capabilityCount, target) => {
    expect(reportAction({ decision, actionableCount, capabilityCount }).href).toBe(target);
  },
);
