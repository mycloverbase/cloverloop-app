import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProLockedNotice } from "@/components/events/events-overview";
import { EventForm } from "@/components/events/event-form";
import { ServiceForm } from "@/components/events/service-form";
import { loadEventsWorkspace } from "@/lib/events/load";

export const metadata: Metadata = { title: "Edit event | CloverLoop creator dashboard", robots: { index: false, follow: false } };

export default async function EditEventPage({ params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  const { supabase, workspace, storefront } = await loadEventsWorkspace();
  if (!workspace.isPro) return <ProLockedNotice />;
  if (kind === "service") {
    const service = workspace.services.find((item) => item.id === id);
    if (!service) notFound();
    return <ServiceForm initial={service} />;
  }
  if (kind !== "event") notFound();
  const event = workspace.events.find((item) => item.id === id);
  if (!event || event.status === "cancelled") notFound();
  const coverImageUrl = event.coverImagePath
    ? supabase.storage.from("storefront-assets").getPublicUrl(event.coverImagePath).data.publicUrl
    : null;
  return (
    <EventForm
      eventType={event.eventType}
      initial={event}
      storefrontId={storefront?.id ?? null}
      coverImageUrl={coverImageUrl}
      hasPaidBookings={event.confirmedCount > 0}
    />
  );
}
