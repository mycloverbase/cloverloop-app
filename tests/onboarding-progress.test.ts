import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getOrInitializeCreatorOnboardingProgress } from "@/lib/account/onboarding-progress";

const userId = "b1917dfd-b485-487c-b441-e4cfa3679217";

const newProgress = {
  current_step: 1,
  completed_steps: [],
  skipped_steps: [],
  version: 0,
  started_at: null,
  completed_at: null,
};

function createClient(
  readResult: { data: typeof newProgress | null; error: null },
  initializeResult: { data: typeof newProgress | null; error: null },
) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(readResult),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  const rpc = vi.fn().mockResolvedValue(initializeResult);
  const supabase = {
    from: vi.fn().mockReturnValue(query),
    rpc,
  } as unknown as SupabaseClient;

  return { supabase, rpc };
}

describe("getOrInitializeCreatorOnboardingProgress", () => {
  it("uses the progress row returned by initialization without a read-after-write", async () => {
    const { supabase, rpc } = createClient(
      { data: null, error: null },
      { data: newProgress, error: null },
    );

    const progress = await getOrInitializeCreatorOnboardingProgress(supabase, userId);

    expect(progress).toEqual(newProgress);
    expect(rpc).toHaveBeenCalledWith("initialize_my_creator_onboarding");
  });

  it("preserves existing onboarding progress without reinitializing it", async () => {
    const existingProgress = { ...newProgress, current_step: 4, version: 3 };
    const { supabase, rpc } = createClient(
      { data: existingProgress, error: null },
      { data: null, error: null },
    );

    const progress = await getOrInitializeCreatorOnboardingProgress(supabase, userId);

    expect(progress).toEqual(existingProgress);
    expect(rpc).not.toHaveBeenCalled();
  });
});
