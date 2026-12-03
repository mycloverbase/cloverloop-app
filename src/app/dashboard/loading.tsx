import { DashboardContentLoading } from "@/components/dashboard/dashboard-loading";

export default function DashboardLoading() {
  return (
    <div role="status" aria-label="Loading dashboard page" aria-busy="true">
      <DashboardContentLoading />
    </div>
  );
}
