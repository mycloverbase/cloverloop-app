import type { Metadata } from "next";
import { ManageBooking } from "@/components/events/manage-booking";
import { DownloadShell } from "@/components/purchase-download";

export const metadata: Metadata = {
  title: "Manage your booking | CloverLoop",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ManageBookingPage() {
  return (
    <DownloadShell>
      <ManageBooking />
    </DownloadShell>
  );
}
