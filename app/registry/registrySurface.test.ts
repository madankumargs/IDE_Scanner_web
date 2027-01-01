import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const page = fs.readFileSync(path.join(root,"app/PublicScanPage.tsx"),"utf8");
const inventory = fs.readFileSync(path.join(root,"app/InventoryClient.tsx"),"utf8");
const query = fs.readFileSync(path.join(root,"lib/publicCatalogQuery.ts"),"utf8");
const css = fs.readFileSync(path.join(root,"app/registry/registry.module.css"),"utf8");

describe("Extension Registry product surface",()=>{
  it("frames registry search around identity and exact releases",()=>{
    expect(page).toContain("Find an extension");
    expect(page).toContain("Check the publisher when names are similar.");
    expect(page).not.toContain("artifact_sha256.slice");
    expect(page).toContain("Each report covers one version. Check again after an update.");
  });
  it("separates the age of published reports from service status",()=>{
    for(const label of ["Extensions","Versions checked","Needs attention","Last published analysis"]) expect(page).toContain(label);
    expect(page).toContain("Age of the newest report shown here.");
    expect(page).toContain("Check service status");
  });
  it("paginates in bounded visible pages",()=>{
    expect(page).toContain("INVENTORY_PAGE_SIZE = historyView ? 1 : 24");
    expect(page).toContain("Current public report pages");
  });
  it("counts matches before paging", () => {
    expect(page).toContain("loadPublicCatalog");
    expect(query).toContain("Math.ceil(rows.length / 24)");
  });
  it("uses compact outcome, severity, and sort filters",()=>{
    expect(inventory).toContain("All outcomes");
    expect(inventory).toContain("All severities");
    expect(inventory).toContain("Recently analyzed");
    expect(inventory).toContain("Clear filters");
    expect(inventory).toContain("router.replace");
    expect(page).toContain("parseCatalogControls");
  });
  it("keeps exact release, scan date, coverage, and action on every card",()=>{
    for(const copy of ["Version","Analyzed ","scan coverage","View extension"]) expect(inventory).toContain(copy);
  });
  it("uses scoped responsive styles",()=>{
    expect(page).toContain("registry.module.css");
    expect(inventory).toContain("registry.module.css");
    expect(css).toContain("@media(max-width:680px)");
  });
});
