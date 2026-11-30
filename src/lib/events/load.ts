import "server-only";
import { requireCreatorContext } from "@/lib/account/server";
import { parseEventsWorkspace } from "@/lib/events/dashboard";
import { getRazorpayOAuthMode } from "@/lib/razorpay/oauth";

/** Events, services and analytics for the signed-in creator (dashboard pages). */
export async function loadEventsWorkspace() {
  const { supabase, user } = await requireCreatorContext();
  const environment = getRazorpayOAuthMode() ?? "test";
  const { data, error } = await supabase.rpc("get_my_events_workspace", { p_environment: environment });
  if (error) {
    console.error("Could not load the creator's events.", { code: error.code });
    throw new Error("Your events could not be loaded. Please try again.");
  }
  const { data: storefront } = await supabase
    .from("creator_storefronts")
    .select("id,username,status")
    .eq("user_id", user.id)
    .maybeSingle();
  return {
    supabase,
    user,
    environment,
    workspace: parseEventsWorkspace(data),
    storefront: storefront as { id: string; username: string; status: string } | null,
  };
}
