import { useEffect } from 'react';

export function NotFoundPage({ onNavigate }: { onNavigate: (path: string) => void }) {
  useEffect(() => {
    document.title = 'Page Not Found — MoveBox';
    let robots = document.querySelector('meta[name="robots"]');
    if (!robots) {
      robots = document.createElement('meta');
      robots.setAttribute('name', 'robots');
      document.head.appendChild(robots);
    }
    robots.setAttribute('content', 'noindex, nofollow');
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical) canonical.remove();

    return () => {
      robots?.setAttribute('content', 'index, follow');
      if (!document.querySelector('link[rel="canonical"]')) {
        const link = document.createElement('link');
        link.setAttribute('rel', 'canonical');
        link.setAttribute('href', window.location.origin + '/');
        document.head.appendChild(link);
      }
    };
  }, []);

  return (
    <div className="state-panel stack" style={{ maxWidth: 520, margin: '32px auto' }}>
      <h1>Page Not Found</h1>
      <p className="muted">That MoveBox page or QR link does not exist or has been revoked.</p>
      <div>
        <button type="button" className="btn btn-primary" onClick={() => onNavigate('/')}>
          Back to MoveBox Home
        </button>
      </div>
    </div>
  );
}
