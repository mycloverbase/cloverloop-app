import type { Metadata } from "next";
import { AutoDm } from "@/components/auto-dm/auto-dm";
import { requireCreatorContext } from "@/lib/account/server";
import { parseAutoDmWorkspace } from "@/lib/auto-dm";

export const metadata: Metadata = {
  title: "Auto DM | CloverLoop creator dashboard",
  robots: { index: false, follow: false },
};

export default async function AutoDmPage() {
  const { supabase, user, profile } = await requireCreatorContext();
  const { data, error } = await supabase.rpc("get_my_auto_dm_waitlist");
  if (error) {
    console.error("Could not load the Auto DM waitlist status.", { code: error.code });
    throw new Error("Auto DM could not be loaded. Please try again.");
  }
  const workspace = parseAutoDmWorkspace(data);
  return (
    <AutoDm
      isPro={workspace.isPro}
      entry={workspace.entry}
      creatorName={profile?.display_name || user.email?.split("@")[0] || "Creator"}
      email={user.email ?? ""}
    />
  );
}
