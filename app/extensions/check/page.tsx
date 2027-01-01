import { notFound } from "next/navigation";

// Keep the checker undiscoverable and inaccessible until hosted quota approval.
export const dynamic = "force-dynamic";

export default function ExtensionCheckPage(): never {
  notFound();
}
