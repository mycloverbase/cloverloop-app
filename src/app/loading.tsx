export default function AppLoading() {
  return (
    <main className="app-route-loading" role="status" aria-label="Loading page" aria-busy="true">
      <div className="app-route-loading-content" aria-hidden="true">
        <div className="app-route-loading-heading">
          <span />
          <span />
          <span />
        </div>
        <div className="app-route-loading-cards">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="app-route-loading-card" key={index}>
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
