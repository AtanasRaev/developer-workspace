import "server-only";
import { notFound } from "next/navigation";
import { withPageErrors } from "@/lib/page-errors";
import { getPageSession } from "@/lib/page-session";
import { isPlatformAdmin } from "@/modules/plans/authorization";

/** Each page checks access before it loads admin data. Layouts and pages can run in parallel. */
export async function requireAdminPage() {
  const principal = await getPageSession();
  if (!principal || !(await withPageErrors(() => isPlatformAdmin(principal.userId)))) notFound();
  return principal;
}
