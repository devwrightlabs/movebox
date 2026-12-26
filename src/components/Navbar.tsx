import { useState } from 'react';
import { BrandMark } from './BrandMark';
import type { UserProfile } from '../../shared/types';

interface NavbarProps {
  pathname: string;
  user: UserProfile | null;
  offline: boolean;
  onNavigate: (path: string) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  signingIn: boolean;
}

const AUTH_NAV = [
  { path: '/app', label: 'Boxes' },
  { path: '/labels', label: 'QR Labels' },
  { path: '/share', label: 'Movers' },
  { path: '/claims', label: 'Claims' },
  { path: '/checklist', label: 'Checklist' },
  { path: '/pass', label: 'Move Pass' },
];

const PUBLIC_NAV = [
  { path: '/', label: 'Home' },
  { path: '/pass', label: 'Move Pass' },
];

export function Navbar({ pathname, user, offline, onNavigate, onSignIn, onSignOut, signingIn }: NavbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const links = user ? AUTH_NAV : PUBLIC_NAV;

  const go = (target: string) => {
    setMenuOpen(false);
    onNavigate(target);
  };

  return (
    <header className="site-header">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <div className="header-inner">
        <a
          href={user ? '/app' : '/'}
          className="brand-link"
          onClick={(e) => {
            e.preventDefault();
            go(user ? '/app' : '/');
          }}
        >
          <BrandMark size={34} />
          <span className="brand-name">MoveBox</span>
        </a>

        {offline && (
          <span className="offline-pill" role="status">
            Offline cache
          </span>
        )}

        <nav className="desktop-nav" aria-label="Primary">
          {links.map((item) => {
            const active = pathname === item.path || (item.path === '/app' && pathname === '/capture');
            return (
              <a
                key={item.path}
                href={item.path}
                className={active ? 'nav-link active' : 'nav-link'}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(item.path);
                }}
              >
                {item.label}
              </a>
            );
          })}
        </nav>

        <div className="header-actions">
          {user ? (
            <>
              <span className="user-badge" title={`Signed in as @${user.piUsername}`}>
                @{user.piUsername}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onSignOut}>
                Sign out
              </button>
            </>
          ) : pathname === '/' ? null : (
            <button type="button" className="btn btn-amber btn-sm" onClick={onSignIn} disabled={signingIn}>
              {signingIn ? 'Connecting…' : 'Sign in with Pi'}
            </button>
          )}
          <button
            type="button"
            className="menu-toggle"
            aria-label="Toggle navigation menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            {menuOpen ? '✕' : '☰'}
          </button>
        </div>
      </div>

      {menuOpen && (
        <nav className="mobile-nav" aria-label="Mobile Primary">
          {links.map((item) => {
            const active = pathname === item.path || (item.path === '/app' && pathname === '/capture');
            return (
              <a
                key={item.path}
                href={item.path}
                className={active ? 'mobile-nav-link active' : 'mobile-nav-link'}
                aria-current={active ? 'page' : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  go(item.path);
                }}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
      )}
    </header>
  );
}
