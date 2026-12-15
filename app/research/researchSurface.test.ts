import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const styles = readFileSync(
  new URL("./research.module.css", import.meta.url),
  "utf8",
);

describe("research index surface", () => {
  it("states the editorial evidence boundary", () => {
    expect(page).toContain("case studies.");
    expect(page).toContain("We check the published version");
    expect(page).toContain("We separate findings from assumptions");
    expect(page).toContain("We explain gaps in coverage");
  });

  it("links research to reproducible benchmark evidence", () => {
    expect(page).toContain('href="/benchmark"');
    expect(page).toContain("No latest-version substitutions");
    expect(page).toContain('href="/registry"');
  });

  it("publishes the Solidity Pro case study as an attributed research note", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "solidity-pro"');
    expect(research).toContain("wallet stealer behind the audit tool");
    expect(research).toContain("Yeeth Security");
  });

  it("publishes the exact-artifact BCAI case without claiming first discovery", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "bcai-rosetta-exact-artifact"');
    expect(research).toContain("b1b9785cdc7be479061f121f282391fba9be013d896d9a54f395621634709216");
    expect(research).toContain("does not claim GuardRails discovered the campaign first");
  });

  it("publishes the exact-artifact EDR Tester case without claiming first discovery", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "edrtester-1-0-4-exact-artifact"');
    expect(research).toContain("d4101a5bc86747f499ef347548e92eb3e1b09ce6acaf34bd1ee07f66400b18af");
    expect(research).toContain("not an ecosystem accuracy claim");
  });

  it("publishes the exact-release Nx Console case without generalizing by publisher", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "nx-console-18-95-0"');
    expect(research).toContain("1a4afce34918bdc74ae3f31edaffffaa0ee074d83618f53edfd88137927340b8");
    expect(research).toContain("not an original discovery claim");
  });

  it("publishes the exact-hash Code Runner vulnerability boundary", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "code-runner-cve-2025-65715"');
    expect(research).toContain("4c8e4aea7dd07c9c20173e71869759fb2ce2f55b9819c4b374172467af03b144");
    expect(research).toContain("not a GuardRails discovery claim");
  });

  it("publishes the Gemini Code Assist preventive-block boundary", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "gemini-code-assist-2-100-0"');
    expect(research).toContain("bbb05ad583f8d3ad97560ec0b5b2e252ac6166020fd1de55bc96ae0458a24b0e");
    expect(research).toContain("not a first-discovery claim about Gemini Code Assist");
  });

  it("publishes the MySQL Client 2 preventive-block boundary", () => {
    const research = readFileSync(new URL("../../lib/research.ts", import.meta.url), "utf8");
    expect(research).toContain('slug: "mysql-client-2-9-0-2"');
    expect(research).toContain("6f1cf09c486df860cf164365cdd8ff80c92d78014e15b10042658fbf70f5475b");
    expect(research).toContain("not a confirmed-malware or confirmed-theft claim");
  });

  it("uses a light responsive and motion-safe surface", () => {
    expect(styles).toContain("#edf7f4");
    expect(styles).toContain("#f4faf8");
    expect(styles).toContain("prefers-reduced-motion");
  });
});
