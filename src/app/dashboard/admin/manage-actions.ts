"use server";

import { revalidatePath } from "next/cache";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export type AdminManageResult = { ok: boolean; message: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Long enough to be permanent; Supabase Auth has no "forever" value.
const DEACTIVATED_BAN = "876000h";

async function adminSession() {
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user || user.app_metadata?.role !== "admin") return null;
  return { supabase, user };
}

function reasonFrom(formData: FormData): string {
  const value = formData.get("reason");
  return typeof value === "string" ? value.trim().slice(0, 500) : "";
}

function confirmed(formData: FormData, expected: string): boolean {
  const value = formData.get("confirm");
  return typeof value === "string" && value.trim().toUpperCase() === expected;
}

function revalidateAdmin(userId: string, username?: string | null) {
  revalidatePath("/dashboard/admin/users");
  revalidatePath(`/dashboard/admin/users/${userId}`);
  revalidatePath("/dashboard/admin/storefronts");
  if (username) revalidatePath(`/${username}`);
}

function adminError(code: string | undefined, fallback: string): string {
  if (code === "42501") return "You can't make this change. Admin accounts and your own account can't be changed here.";
  if (code === "P0002") return "That record no longer exists. Reload the page.";
  if (code === "22023") return "Add a reason before confirming.";
  return fallback;
}

/** Deactivate (or reactivate) an account. Records are kept; sign-in is blocked through Supabase Auth. */
export async function setAccountStatusAction(userId: string, formData: FormData): Promise<AdminManageResult> {
  const session = await adminSession();
  if (!session) return { ok: false, message: "Admin access could not be verified. Sign in again." };
  if (!UUID.test(userId)) return { ok: false, message: "Choose a valid account." };
  const status = formData.get("status") === "active" ? "active" : "deactivated";
  const reason = reasonFrom(formData);
  if (status === "deactivated") {
    if (!reason) return { ok: false, message: "Add a reason for deactivating this account." };
    if (!confirmed(formData, "DEACTIVATE")) return { ok: false, message: "Type DEACTIVATE to confirm." };
  }

  const { data, error } = await session.supabase.rpc("admin_set_account_status", {
    p_user_id: userId,
    p_status: status,
    p_reason: reason || null,
  });
  if (error) {
    console.error("Admin could not change an account status.", { code: error.code });
    return { ok: false, message: adminError(error.code, "The account could not be updated. Please try again.") };
  }
  const result = data as { storefront_username?: unknown } | null;
  const username = typeof result?.storefront_username === "string" ? result.storefront_username : null;

  // Block (or restore) sign-in. Existing sessions end when their access token expires.
  const service = createSupabaseAdminClient();
  let signInUpdated = false;
  if (service) {
    const { error: banError } = await service.auth.admin.updateUserById(userId, {
      ban_duration: status === "deactivated" ? DEACTIVATED_BAN : "none",
    });
    signInUpdated = !banError;
    if (banError) console.error("Could not update the sign-in ban for an account.", { status: banError.status });
  }
  const { error: auditError } = await session.supabase.rpc("admin_record_audit", {
    p_action: status === "deactivated" ? "auth_sign_in_blocked" : "auth_sign_in_restored",
    p_target_user_id: userId,
    p_target_type: "account",
    p_target_id: userId,
    p_metadata: { succeeded: signInUpdated },
  });
  if (auditError) console.error("Could not record the sign-in change in the admin audit log.", { code: auditError.code });
  revalidateAdmin(userId, username);

  if (!signInUpdated) {
    return {
      ok: false,
      message: status === "deactivated"
        ? "The account is deactivated and its storefront is offline, but sign-in couldn't be blocked. Try again, or ban the user in Supabase Auth."
        : "The account is active again, but sign-in couldn't be restored. Try again, or lift the ban in Supabase Auth.",
    };
  }
  return {
    ok: true,
    message: status === "deactivated"
      ? "Account deactivated. Sign-in is blocked and the storefront is offline. Orders, payments and buyers' downloads are kept."
      : "Account reactivated. The creator can sign in and republish their storefront.",
  };
}

export async function setProductPublishedAction(userId: string, productId: string, formData: FormData): Promise<AdminManageResult> {
  const session = await adminSession();
  if (!session) return { ok: false, message: "Admin access could not be verified. Sign in again." };
  if (!UUID.test(productId) || !UUID.test(userId)) return { ok: false, message: "Choose a valid product." };
  const publish = formData.get("published") === "true";
  const reason = reasonFrom(formData);
  if (!publish && !reason) return { ok: false, message: "Add a reason for unpublishing this product." };
  const { data, error } = await session.supabase.rpc("admin_set_product_published", {
    p_product_id: productId,
    p_published: publish,
    p_reason: reason || null,
  });
  if (error) {
    console.error("Admin could not change a product.", { code: error.code });
    return { ok: false, message: adminError(error.code, "The product could not be updated. Please try again.") };
  }
  const result = data as { storefront_username?: unknown } | null;
  const username = typeof result?.storefront_username === "string" ? result.storefront_username : null;
  revalidateAdmin(userId, username);
  if (username) revalidatePath(`/${username}/products/${productId}`);
  return {
    ok: true,
    message: publish
      ? "The lock is lifted. The creator can make the product live again from their dashboard."
      : "Product unpublished. New purchases are blocked; past orders and buyers' downloads are kept.",
  };
}

export async function setStorefrontPublishedAction(userId: string, storefrontId: string, formData: FormData): Promise<AdminManageResult> {
  const session = await adminSession();
  if (!session) return { ok: false, message: "Admin access could not be verified. Sign in again." };
  if (!UUID.test(storefrontId) || !UUID.test(userId)) return { ok: false, message: "Choose a valid storefront." };
  const publish = formData.get("published") === "true";
  const reason = reasonFrom(formData);
  if (!publish) {
    if (!reason) return { ok: false, message: "Add a reason for unpublishing this storefront." };
    if (!confirmed(formData, "UNPUBLISH")) return { ok: false, message: "Type UNPUBLISH to confirm." };
  }
  const { data, error } = await session.supabase.rpc("admin_set_storefront_published", {
    p_storefront_id: storefrontId,
    p_published: publish,
    p_reason: reason || null,
  });
  if (error) {
    console.error("Admin could not change a storefront.", { code: error.code });
    return { ok: false, message: adminError(error.code, "The storefront could not be updated. Please try again.") };
  }
  const result = data as { username?: unknown } | null;
  revalidateAdmin(userId, typeof result?.username === "string" ? result.username : null);
  return {
    ok: true,
    message: publish
      ? "The lock is lifted. The creator can republish their storefront."
      : "Storefront unpublished. Its public page now returns 404, and the creator can't republish it until you lift the lock.",
  };
}

export async function setWaitlistStatusAction(entryId: string, formData: FormData): Promise<AdminManageResult> {
  const session = await adminSession();
  if (!session) return { ok: false, message: "Admin access could not be verified. Sign in again." };
  const status = formData.get("status");
  if (!UUID.test(entryId) || (status !== "waiting" && status !== "invited" && status !== "declined")) {
    return { ok: false, message: "Choose a valid status." };
  }
  const { error } = await session.supabase.rpc("admin_set_auto_dm_waitlist_status", { p_entry_id: entryId, p_status: status });
  if (error) {
    console.error("Admin could not update a waitlist entry.", { code: error.code });
    return { ok: false, message: "The waitlist entry could not be updated." };
  }
  revalidatePath("/dashboard/admin/auto-dm");
  return { ok: true, message: "Waitlist status updated." };
}
