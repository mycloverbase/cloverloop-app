"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/account/types";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Shows or hides Send a Cheer on the creator's storefront. Only Pro Creators can switch it on. */
export async function setCheersEnabledAction(enabled: boolean): Promise<ActionResult> {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: "Settings are unavailable right now." };
  const { error } = await supabase.rpc("set_my_cheers_enabled", { p_enabled: enabled === true });
  if (error) {
    if (error.code === "PRORQ") {
      return { ok: false, message: "Send a Cheer is part of Pro Creator. Upgrade on the Billing page to turn it on." };
    }
    console.error("Gift settings could not be saved.", { code: error.code });
    return { ok: false, message: "Your setting couldn't be saved. Please try again." };
  }
  revalidatePath("/dashboard/gifts");
  return {
    ok: true,
    message: enabled
      ? "Send a Cheer is now on your storefront."
      : "Send a Cheer is hidden from your storefront. Past gifts stay here.",
  };
}
