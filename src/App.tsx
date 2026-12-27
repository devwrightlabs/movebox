import { useCallback, useEffect, useState } from 'react';
import { Navbar } from './components/Navbar';
import { Toast, type ToastMessage } from './components/Toast';
import { HomePage } from './pages/HomePage';
import { DashboardPage } from './pages/DashboardPage';
import { LabelsPage } from './pages/LabelsPage';
import { SharePage } from './pages/SharePage';
import { GuestSharePage } from './pages/GuestSharePage';
import { PeekPage } from './pages/PeekPage';
import { ClaimsPage } from './pages/ClaimsPage';
import { ChecklistPage } from './pages/ChecklistPage';
import { PassPage } from './pages/PassPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { api, clearOfflineManifests, setStoredSessionToken } from './lib/api';
import { UNPACK_UNDO_KEY } from './lib/unpackChecklist';
import { authenticateWithPi } from './lib/pi';
import { isValidStaticAppRoute, matchGuestShareRoute, matchPeekRoute } from '../shared/routes';
import type { UserProfile } from '../shared/types';

export function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname || '/');
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [offline, setOffline] = useState<boolean>(() => typeof navigator !== 'undefined' && !navigator.onLine);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const notify = useCallback((text: string, tone: 'success' | 'error' | 'info' = 'info') => {
    const id = Date.now();
    setToast({ id, text, tone });
    setTimeout(() => {
      setToast((cur) => (cur?.id === id ? null : cur));
    }, 4500);
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const res = await api.getMe();
      setUser(res.authenticated === false || !res.user ? null : res.user);
    } catch {
      setUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
    const onPop = () => setPathname(window.location.pathname || '/');
    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);
    window.addEventListener('popstate', onPop);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [refreshUser]);

  const navigate = useCallback((target: string) => {
    if (target !== window.location.pathname) {
      window.history.pushState({}, '', target);
    }
    setPathname(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleSignIn = async () => {
    setSigningIn(true);
    try {
      const { accessToken } = await authenticateWithPi();
      const res = await api.signInWithPi(accessToken);
      setStoredSessionToken(res.sessionToken);
      setUser(res.user);
      notify(`Welcome back, @${res.user.piUsername}!`, 'success');
      if (pathname === '/') navigate('/app');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Pi sign-in failed', 'error');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setStoredSessionToken(null);
    clearOfflineManifests();
    try {
      window.localStorage.removeItem(UNPACK_UNDO_KEY);
    } catch {
      // Storage blocked; nothing to delete.
    }
    setUser(null);
    navigate('/');
    notify('Signed out of MoveBox.', 'info');
  };

  const guestMatch = matchGuestShareRoute(pathname);
  const peekMatch = matchPeekRoute(pathname);

  const renderPage = () => {
    if (guestMatch) {
      return <GuestSharePage token={guestMatch.token} onNotify={notify} />;
    }
    if (peekMatch) {
      return <PeekPage token={peekMatch.token} boxCode={peekMatch.boxCode} />;
    }
    if (!isValidStaticAppRoute(pathname)) {
      return <NotFoundPage onNavigate={navigate} />;
    }
    if (pathname === '/pass') {
      return <PassPage user={user} onSignIn={handleSignIn} onRefreshUser={refreshUser} onNotify={notify} />;
    }
    if (pathname === '/') {
      return <HomePage user={user} signingIn={signingIn} onSignIn={handleSignIn} onNavigate={navigate} />;
    }
    if (authLoading) {
      return (
        <div className="stack" aria-busy="true">
          <div className="card skeleton" style={{ height: 120 }} />
          <div className="card skeleton" style={{ height: 220 }} />
        </div>
      );
    }
    if (!user) {
      return (
        <div className="state-panel stack" style={{ maxWidth: 520, margin: '28px auto' }}>
          <h1>Sign in with Pi to access your MoveBox</h1>
          <p className="muted">Your boxes, QR labels, mover links, and SHA-256 damage claim proofs are tied securely to your Pi account.</p>
          <div>
            <button type="button" className="btn btn-amber" onClick={handleSignIn} disabled={signingIn}>
              {signingIn ? 'Connecting…' : 'Sign in with Pi'}
            </button>
          </div>
        </div>
      );
    }
    if (pathname === '/app' || pathname === '/capture') {
      return <DashboardPage user={user} offline={offline} onNotify={notify} onNavigate={navigate} onRefreshUser={refreshUser} />;
    }
    if (pathname === '/labels') {
      return <LabelsPage onNotify={notify} />;
    }
    if (pathname === '/share') {
      return <SharePage onNotify={notify} />;
    }
    if (pathname === '/claims') {
      return <ClaimsPage onNotify={notify} />;
    }
    if (pathname === '/checklist') {
      return <ChecklistPage user={user} onNotify={notify} onRefreshUser={refreshUser} />;
    }
    return <NotFoundPage onNavigate={navigate} />;
  };

  return (
    <>
      <Navbar
        pathname={pathname}
        user={user}
        offline={offline}
        onNavigate={navigate}
        onSignIn={handleSignIn}
        onSignOut={handleSignOut}
        signingIn={signingIn}
      />
      <main id="main" className="main-container">
        {renderPage()}
      </main>
      <footer className="site-footer">
        <div className="footer-inner">
          <span>MoveBox — Moving-Day Command Center &amp; Damage Claim Proof</span>
          <span>Non-custodial Pi payments • Powered by PegPay</span>
        </div>
      </footer>
      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}
