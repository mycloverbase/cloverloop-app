"use server";

import { revalidatePath } from "next/cache";
import { AUTO_DM_USE_CASE_MAX, normaliseInstagramUsername } from "@/lib/auto-dm";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type JoinWaitlistResult =
  | { ok: true; message: string }
  | { ok: false; message: string; field?: "instagram_username" | "use_case" };

/** Adds the signed-in Pro Creator to the Auto DM waitlist (once per creator). */
export async function joinAutoDmWaitlistAction(formData: FormData): Promise<JoinWaitlistResult> {
  const rawHandle = formData.get("instagram_username");
  const rawUseCase = formData.get("use_case");
  const handle = typeof rawHandle === "string" ? normaliseInstagramUsername(rawHandle) : null;
  if (!handle) {
    return { ok: false, field: "instagram_username", message: "Enter your Instagram username: letters, numbers, full stops or underscores, up to 30 characters." };
  }
  const useCase = typeof rawUseCase === "string" ? rawUseCase.trim() : "";
  if (useCase.length > AUTO_DM_USE_CASE_MAX) {
    return { ok: false, field: "use_case", message: `Keep your answer under ${AUTO_DM_USE_CASE_MAX.toLocaleString("en-IN")} characters.` };
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return { ok: false, message: "The waitlist is unavailable right now. Please try again." };
  const { error } = await supabase.rpc("join_auto_dm_waitlist", {
    p_instagram_username: handle,
    p_use_case: useCase || null,
  });
  if (error) {
    if (error.code === "AWDUP") return { ok: false, message: "You're already on the Auto DM waitlist." };
    if (error.code === "PRORQ") return { ok: false, message: "Auto DM is a Pro Creator feature. Upgrade on the Billing page to join the waitlist." };
    if (error.code === "22023") return { ok: false, field: "instagram_username", message: "Check your Instagram username and try again." };
    console.error("Could not join the Auto DM waitlist.", { code: error.code });
    return { ok: false, message: "You couldn't be added to the waitlist. Please try again." };
  }
  revalidatePath("/dashboard/auto-dm");
  return { ok: true, message: "You're on the Auto DM waitlist. We'll email you when it's ready." };
}
