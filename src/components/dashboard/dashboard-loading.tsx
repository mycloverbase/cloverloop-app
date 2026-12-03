function LoadingCard() {
  return (
    <div className="dashboard-loading-card">
      <span className="dashboard-loading-line dashboard-loading-line-short" />
      <span className="dashboard-loading-line dashboard-loading-line-value" />
      <span className="dashboard-loading-line" />
    </div>
  );
}

export function DashboardContentLoading() {
  return (
    <div className="dashboard-content-skeleton" aria-hidden="true">
      <div className="dashboard-loading-heading">
        <span className="dashboard-loading-line dashboard-loading-line-short" />
        <span className="dashboard-loading-line dashboard-loading-line-title" />
      </div>
      <div className="dashboard-loading-cards">
        <LoadingCard />
        <LoadingCard />
        <LoadingCard />
      </div>
      <div className="dashboard-loading-table">
        <span className="dashboard-loading-line dashboard-loading-line-title" />
        {Array.from({ length: 5 }, (_, index) => (
          <span className="dashboard-loading-table-row" key={index} />
        ))}
      </div>
    </div>
  );
}

export function DashboardShellLoading() {
  return (
    <div
      className="dashboard-loading-shell"
      role="status"
      aria-label="Loading creator dashboard"
      aria-busy="true"
    >
      <header className="dashboard-loading-topbar">
        <span className="dashboard-loading-brand" />
        <span className="dashboard-loading-avatar" />
      </header>
      <div className="dashboard-loading-frame">
        <aside className="dashboard-loading-sidebar" aria-hidden="true">
          {Array.from({ length: 7 }, (_, index) => (
            <span className="dashboard-loading-nav-item" key={index} />
          ))}
        </aside>
        <main className="dashboard-loading-main">
          <DashboardContentLoading />
        </main>
      </div>
    </div>
  );
}
