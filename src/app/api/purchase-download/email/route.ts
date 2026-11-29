import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  verifyEntitlementDownloadTicket,
  verifyPurchaseDownloadTicket,
} from "@/lib/razorpay/purchase-email";

export const runtime = "nodejs";

type PurchaseEntitlement = {
  id?: string;
  order_id: string;
  creator_id: string;
  storefront_id: string;
  product_id: string;
  expires_at: string;
  status: string;
  download_count: number;
  max_downloads: number;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store, private",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(request: Request) {
  const admin = createSupabaseAdminClient();
  if (!admin) return jsonResponse({ error: "Download is unavailable." }, 503);

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse({ error: "Invalid download request." }, 400);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid download request." }, 400);
  }

  const { orderId, expiresAt, signature, entitlementId } = body;
  if (typeof orderId !== "string" || typeof expiresAt !== "number" || typeof signature !== "string") {
    return jsonResponse({ error: "This download link is invalid or expired." }, 400);
  }
  // Links from multi-product emails identify the purchased product (entitlement). Links sent
  // before carts existed only identify the order and keep working for single-product orders.
  const perProductLink = entitlementId !== undefined;
  if (perProductLink) {
    if (
      typeof entitlementId !== "string" ||
      !uuidPattern.test(entitlementId) ||
      !verifyEntitlementDownloadTicket(orderId, entitlementId, expiresAt, signature)
    ) {
      return jsonResponse({ error: "This download link is invalid or expired." }, 400);
    }
  } else if (!verifyPurchaseDownloadTicket(orderId, expiresAt, signature)) {
    return jsonResponse({ error: "This download link is invalid or expired." }, 400);
  }

  let entitlementQuery = admin
    .from("product_purchase_entitlements")
    .select("id,order_id,creator_id,storefront_id,product_id,expires_at,status,download_count,max_downloads")
    .eq("order_id", orderId);
  if (perProductLink) entitlementQuery = entitlementQuery.eq("id", entitlementId as string);
  const { data: entitlementData, error: entitlementError } = await entitlementQuery.maybeSingle();
  if (entitlementError) {
    if (entitlementError.code === "PGRST116") {
      return jsonResponse({ error: "Use the download links from your most recent purchase email." }, 404);
    }
    console.error("Email purchase entitlement could not be loaded.");
    return jsonResponse({ error: "Download is temporarily unavailable." }, 503);
  }
  if (!entitlementData) {
    return jsonResponse({ error: "This download link is invalid or expired." }, 404);
  }
  const entitlement = entitlementData as PurchaseEntitlement;
  if (
    entitlement.status !== "active" ||
    Math.floor(new Date(entitlement.expires_at).getTime() / 1000) !== expiresAt ||
    new Date(entitlement.expires_at).getTime() <= Date.now() ||
    entitlement.download_count >= entitlement.max_downloads
  ) {
    return jsonResponse({ error: "This download link is expired or has reached its limit." }, 410);
  }

  let orderQuery = admin
    .from("razorpay_checkout_orders")
    .select("order_status,fulfillment_status")
    .eq("id", entitlement.order_id)
    .eq("creator_id", entitlement.creator_id);
  if (!perProductLink) orderQuery = orderQuery.eq("product_id", entitlement.product_id);
  const { data: order, error: orderError } = await orderQuery.maybeSingle();
  if (orderError) {
    console.error("Email purchase order could not be loaded.");
    return jsonResponse({ error: "Download is temporarily unavailable." }, 503);
  }
  if (!order || order.order_status !== "paid" || order.fulfillment_status !== "ready") {
    return jsonResponse({ error: "This purchase is not available for download." }, 403);
  }

  const { data: product, error: productError } = await admin
    .from("storefront_products")
    .select("file_path,file_name")
    .eq("id", entitlement.product_id)
    .eq("storefront_id", entitlement.storefront_id)
    .eq("user_id", entitlement.creator_id)
    .eq("is_active", true)
    .is("deleted_at", null)
    .maybeSingle();
  if (productError) {
    console.error("Email purchase file metadata could not be loaded.");
    return jsonResponse({ error: "Download is temporarily unavailable." }, 503);
  }
  if (!product || typeof product.file_path !== "string" || !product.file_path) {
    return jsonResponse({ error: "This product is no longer available for download." }, 403);
  }

  const { data: storefront, error: storefrontError } = await admin
    .from("creator_storefronts")
    .select("id")
    .eq("id", entitlement.storefront_id)
    .eq("user_id", entitlement.creator_id)
    .eq("status", "published")
    .is("deleted_at", null)
    .maybeSingle();
  if (storefrontError) {
    console.error("Email purchase storefront could not be checked.");
    return jsonResponse({ error: "Download is temporarily unavailable." }, 503);
  }
  if (!storefront) {
    return jsonResponse({ error: "This product is no longer available for download." }, 403);
  }

  const { data: signedFile, error: signedFileError } = await admin.storage
    .from("product-files")
    .createSignedUrl(product.file_path, 60, {
      download: product.file_name || true,
    });
  if (signedFileError || !signedFile?.signedUrl) {
    console.error("Email purchase download URL could not be created.");
    return jsonResponse({ error: "Unable to prepare the download. Please retry." }, 503);
  }

  const { error: recordError } = perProductLink
    ? await admin.rpc("record_paid_product_download_by_entitlement", {
        p_order_id: entitlement.order_id,
        p_entitlement_id: entitlementId,
      })
    : await admin.rpc("record_paid_product_download_by_order", { p_order_id: entitlement.order_id });
  if (recordError) {
    if (recordError.message.includes("purchase_download_not_available")) {
      return jsonResponse({ error: "This download link is expired or has reached its limit." }, 410);
    }
    console.error("Email purchase download count could not be recorded.");
    return jsonResponse({ error: "Download is temporarily unavailable." }, 503);
  }
  return jsonResponse({ downloadUrl: signedFile.signedUrl });
}
