import type { Metadata } from "next";
import { CreateChoices, ProLockedNotice } from "@/components/events/events-overview";
import { EventForm } from "@/components/events/event-form";
import { ServiceForm } from "@/components/events/service-form";
import { loadEventsWorkspace } from "@/lib/events/load";

export const metadata: Metadata = { title: "Create event | CloverLoop creator dashboard", robots: { index: false, follow: false } };

export default async function NewEventPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const { type } = await searchParams;
  const { workspace, storefront } = await loadEventsWorkspace();
  if (!workspace.isPro) {
    return (
      <>
        <ProLockedNotice />
        <CreateChoices disabled />
      </>
    );
  }
  if (!storefront) {
    return <p className="dashboard-message dashboard-message-warning">Create your storefront first: events are sold from it.</p>;
  }
  if (type === "service") return <ServiceForm />;
  if (type === "workshop" || type === "live_show") {
    return <EventForm eventType={type} storefrontId={storefront.id} coverImageUrl={null} hasPaidBookings={false} />;
  }
  return <CreateChoices disabled={false} />;
}
