import type { SupabaseClient } from "@supabase/supabase-js";

export type CreatorOnboardingProgress = {
  current_step: number;
  completed_steps: number[];
  skipped_steps: number[];
  version: number;
  started_at: string | null;
  completed_at: string | null;
};

const progressColumns = "current_step,completed_steps,skipped_steps,version,started_at,completed_at";

export async function getOrInitializeCreatorOnboardingProgress(
  supabase: SupabaseClient,
  userId: string,
): Promise<CreatorOnboardingProgress> {
  const { data, error } = await supabase
    .from("creator_onboarding_progress")
    .select(progressColumns)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("Could not load creator onboarding progress.", error);
    throw new Error("Your onboarding progress could not be loaded. Please try again.");
  }
  if (data) return data as CreatorOnboardingProgress;

  const { data: initializedData, error: initializeError } = await supabase.rpc(
    "initialize_my_creator_onboarding",
  );
  if (initializeError) {
    console.error("Could not initialize creator onboarding progress.", initializeError);
    throw new Error("Your storefront setup could not be started. Please try again.");
  }

  const initializedRow = Array.isArray(initializedData) ? initializedData[0] : initializedData;
  if (!initializedRow || typeof initializedRow !== "object" || Array.isArray(initializedRow)) {
    console.error("Creator onboarding initialization returned no progress row.");
    throw new Error("Your onboarding progress could not be loaded. Please try again.");
  }
  return initializedRow as CreatorOnboardingProgress;
}
