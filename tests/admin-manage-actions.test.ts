import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  rpc: vi.fn(),
  updateUserById: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({ auth: { admin: { updateUserById: mocks.updateUserById } } }),
}));

import {
  setAccountStatusAction,
  setProductPublishedAction,
  setStorefrontPublishedAction,
} from "@/app/dashboard/admin/manage-actions";

const USER = "aaaaaaaa-0000-4000-8000-000000000001";
const PRODUCT = "9a000000-0000-4000-8000-000000000001";
const STORE = "5a000000-0000-4000-8000-000000000001";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  mocks.getUser.mockResolvedValue({ data: { user: { id: "admin-id", app_metadata: { role: "admin" } } }, error: null });
  mocks.rpc.mockResolvedValue({ data: { storefront_username: "pro-store" }, error: null });
  mocks.updateUserById.mockResolvedValue({ error: null });
});

describe("admin account actions", () => {
  it("rejects anyone who isn't an admin, before touching the database", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: { id: "creator", app_metadata: {} } }, error: null });
    const result = await setAccountStatusAction(USER, form({ status: "deactivated", reason: "x", confirm: "DEACTIVATE" }));
    expect(result.ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });

  it("needs a reason and the typed confirmation to deactivate", async () => {
    expect((await setAccountStatusAction(USER, form({ status: "deactivated", confirm: "DEACTIVATE" }))).ok).toBe(false);
    expect((await setAccountStatusAction(USER, form({ status: "deactivated", reason: "Fraud", confirm: "yes" }))).ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("deactivates through the database, bans sign-in and audits the ban", async () => {
    const result = await setAccountStatusAction(USER, form({ status: "deactivated", reason: "Fraud report", confirm: "deactivate" }));
    expect(result.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_set_account_status", { p_user_id: USER, p_status: "deactivated", p_reason: "Fraud report" });
    expect(mocks.updateUserById).toHaveBeenCalledWith(USER, { ban_duration: "876000h" });
    expect(mocks.rpc).toHaveBeenCalledWith("admin_record_audit", expect.objectContaining({ p_action: "auth_sign_in_blocked", p_metadata: { succeeded: true } }));
  });

  it("reactivation lifts the ban", async () => {
    await setAccountStatusAction(USER, form({ status: "active" }));
    expect(mocks.updateUserById).toHaveBeenCalledWith(USER, { ban_duration: "none" });
  });

  it("says so when the sign-in ban couldn't be applied", async () => {
    mocks.updateUserById.mockResolvedValue({ error: { status: 500 } });
    const result = await setAccountStatusAction(USER, form({ status: "deactivated", reason: "Fraud", confirm: "DEACTIVATE" }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/sign-in couldn't be blocked/);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_record_audit", expect.objectContaining({ p_metadata: { succeeded: false } }));
  });

  it("explains a database refusal (own or admin account)", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
    const result = await setAccountStatusAction(USER, form({ status: "deactivated", reason: "x", confirm: "DEACTIVATE" }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Admin accounts and your own account/);
    expect(mocks.updateUserById).not.toHaveBeenCalled();
  });
});

describe("admin product and storefront actions", () => {
  it("unpublishing a product needs a reason", async () => {
    expect((await setProductPublishedAction(USER, PRODUCT, form({ published: "false" }))).ok).toBe(false);
    const result = await setProductPublishedAction(USER, PRODUCT, form({ published: "false", reason: "Copyright" }));
    expect(result.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_set_product_published", { p_product_id: PRODUCT, p_published: false, p_reason: "Copyright" });
  });

  it("unpublishing a storefront needs a reason and UNPUBLISH", async () => {
    expect((await setStorefrontPublishedAction(USER, STORE, form({ published: "false", reason: "Policy" }))).ok).toBe(false);
    const result = await setStorefrontPublishedAction(USER, STORE, form({ published: "false", reason: "Policy", confirm: "UNPUBLISH" }));
    expect(result.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("admin_set_storefront_published", { p_storefront_id: STORE, p_published: false, p_reason: "Policy" });
  });

  it("rejects invalid ids", async () => {
    expect((await setProductPublishedAction(USER, "nope", form({ published: "true" }))).ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
