import "server-only";
import { redirect } from "next/navigation";
import { requireCreatorContext } from "@/lib/account/server";

/**
 * Admin pages: the signed-in user must carry the admin role in their app metadata. The database
 * checks the same claim (is_cloverloop_admin) inside every admin function, so hiding the UI is
 * never the only protection.
 */
export async function requireAdminContext() {
  const context = await requireCreatorContext();
  if (context.user.app_metadata?.role !== "admin") redirect("/dashboard");
  return context;
}
