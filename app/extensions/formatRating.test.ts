import { expect, it } from "vitest";
import { formatRating } from "./formatRating";

it("displays ratings to one decimal on the marketplace scale", () => {
  expect(formatRating(4.178890705108643)).toBe("4.2 / 5");
  expect(formatRating("5")).toBe("5.0 / 5");
  for (const value of [0, null, undefined, NaN, 6]) expect(formatRating(value)).toBeNull();
});
