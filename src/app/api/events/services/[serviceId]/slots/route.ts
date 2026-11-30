import { NextResponse } from "next/server";
import { checkFreeProductRateLimit } from "@/lib/free-products/server";
import { AvailabilityError, getServiceSlots } from "@/lib/events/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** Bookable start times for one date (YYYY-MM-DD in the service's time zone). */
export async function GET(request: Request, { params }: { params: Promise<{ serviceId: string }> }) {
  const { serviceId } = await params;
  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!uuid.test(serviceId) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))) {
    return json({ error: "Invalid request." }, 400);
  }
  const admin = createSupabaseAdminClient();
  if (!admin) return json({ error: "Unavailable." }, 503);
  const clientIp = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  try {
    if (!(await checkFreeProductRateLimit(admin, [{ key: `service-slots:${clientIp}`, maxRequests: 240 }]))) {
      return json({ error: "Too many requests. Please slow down." }, 429);
    }
    const result = await getServiceSlots(admin, serviceId, date);
    return json(result);
  } catch (error) {
    if (error instanceof AvailabilityError) {
      return error.code === "not_found"
        ? json({ error: "This service isn't available." }, 404)
        : json({ error: "We can't check the creator's calendar right now. Please try again shortly.", code: "calendar_unavailable" }, 503);
    }
    return json({ error: "Availability is temporarily unavailable." }, 503);
  }
}
