import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { DashboardShellLoading } from "@/components/dashboard/dashboard-loading";
import {
  getAvatarSignedUrl,
  getCreatorName,
  requireCreatorContext,
} from "@/lib/account/server";

export const metadata: Metadata = {
  title: "Creator dashboard | CloverLoop",
  robots: { index: false, follow: false },
};

export const dynamic = "force-dynamic";

async function AuthenticatedDashboard({
  children,
}: {
  children: React.ReactNode;
}) {
  const context = await requireCreatorContext();
  const { supabase, user, profile } = context;
  const email = user.email ?? "";
  const creatorName = getCreatorName(profile.display_name, email);
  const avatarUrl = await getAvatarSignedUrl(supabase, profile.avatar_path);

  return (
    <DashboardShell
      creatorName={creatorName}
      email={email}
      avatarUrl={avatarUrl}
      isAdmin={user.app_metadata?.role === "admin"}
    >
      {children}
    </DashboardShell>
  );
}

export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <Suspense fallback={<DashboardShellLoading />}>
      <AuthenticatedDashboard>{children}</AuthenticatedDashboard>
    </Suspense>
  );
}
