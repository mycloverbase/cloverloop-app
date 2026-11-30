import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { processBookingNotifications } from "@/lib/events/notifications";
import { retryPendingMeetings } from "@/lib/events/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";
export const maxDuration = 120;

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  const authorization = request.headers.get("authorization");
  if (!secret || !authorization?.startsWith("Bearer ")) return false;
  const provided = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(secret);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

/** Daily: release expired holds, complete past bookings, retry Meet links, send queued emails. */
export async function GET(request: Request) {
  if (!isAuthorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  const admin = createSupabaseAdminClient();
  if (!admin) return NextResponse.json({ error: "Unavailable." }, { status: 503 });
  const [{ data: expired }, { data: completed }] = await Promise.all([
    admin.rpc("expire_stale_booking_holds", { p_creator_id: null }),
    admin.rpc("complete_past_bookings"),
  ]);
  const meetings = await retryPendingMeetings(admin, 25);
  const notifications = await processBookingNotifications(admin, 25);
  return NextResponse.json(
    { expiredHolds: expired ?? 0, completedBookings: completed ?? 0, meetings, notifications },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
