import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");
const css = readFileSync(
  new URL("./reports.module.css", import.meta.url),
  "utf8",
);
const chrome = readFileSync(
  new URL("../companyChrome.module.css", import.meta.url),
  "utf8",
);
const dashboard = readFileSync(
  new URL("./[id]/page.tsx", import.meta.url),
  "utf8",
);
const posture = readFileSync(
  new URL("./[id]/posture/page.tsx", import.meta.url),
  "utf8",
);
const detail = readFileSync(
  new URL("./[id]/extensions/[extensionId]/page.tsx", import.meta.url),
  "utf8",
);
const authority = readFileSync(
  new URL("../authority.css", import.meta.url),
  "utf8",
);
const refresh = readFileSync(
  new URL("../visual-refresh.css", import.meta.url),
  "utf8",
);
const primitives = readFileSync(
  new URL("../ui/primitives.module.css", import.meta.url),
  "utf8",
);
const globals = readFileSync(
  new URL("../globals.css", import.meta.url),
  "utf8",
);

describe("reports product surface", () => {
  it("leads with portable evidence and represents local storage honestly", () => {
    expect(page).toContain("Your saved");
    expect(page).toContain("Your files stay in your browser");
    expect(page).toContain("Stored in this browser");
    expect(page).toContain("Import a report");
  });

  it("supports loading, empty, populated, and confirmed-delete states", () => {
    expect(page).toContain("Opening your local report library");
    expect(page).toContain("No reports saved on this device");
    expect(page).toContain("pendingDelete === report.id");
    expect(page).toContain('role="alertdialog"');
  });

  it("shows only real report counts and uses the shared responsive theme", () => {
    expect(css).toContain("var(--ui-canvas)");
    expect(css).toContain("var(--ui-type)");
    expect(css).toContain("@media(max-width:800px)");
    expect(page).not.toContain("EXAMPLE REPORT");
    expect(page).toContain("ready && reports.length > 0");
  });

  it("pairs the new control foreground with its dark background", () => {
    expect(chrome).toContain("background: var(--ui-raised)");
    expect(chrome).toContain("color: var(--ui-type)");
    expect(chrome).not.toContain("#2a342f");
    expect(css).not.toContain("#2e3b0e");
  });

  it("keeps the light button contract token-driven", () => {
    expect(authority).toContain("--ledger-signal-soft: #edf7f4");
    expect(authority).toContain("--ledger-signal-hover: #dcefeb");
    expect(authority).toContain("--ledger-focus: #2f7f76");
    expect(authority).toContain("--faint: #655c57");
    expect(authority).toContain("--brand-ink: var(--ledger-signal-ink)");
    expect(refresh).not.toContain(".button,button,input,select,textarea");
    expect(globals).not.toContain("background: #2a342f");
    expect(primitives).toContain("background:var(--ledger-signal-soft)");
    expect(primitives).toContain("color:var(--brand-ink)");
  });

  it("does not present hydrated report state as missing while it loads", () => {
    for (const route of [dashboard, posture, detail]) {
      expect(route).toContain("const [ready, setReady] = useState(false)");
      expect(route).toContain("Opening report…");
      expect(route).toContain('aria-busy="true"');
    }
  });
});
