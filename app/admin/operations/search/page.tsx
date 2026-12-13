import { requireAdminPage } from "@/lib/admin/access";
import SearchVisibility from "../SearchVisibility";

export const dynamic = "force-dynamic";

export default async function AdminSearchPage() {
  await requireAdminPage("analytics:read");
  return (
    <main className="adminPage">
      <div className="adminHeading">
        <div>
          <p className="adminEyebrow">Administration / Search visibility</p>
          <h1>Search visibility</h1>
          <p>Check the sitemap and the freshness of published scan evidence.</p>
        </div>
      </div>
      <SearchVisibility />
    </main>
  );
}
