import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import type { PegPayQuoteResponse, UserProfile } from '../../shared/types';

interface HomePageProps {
  user: UserProfile | null;
  signingIn: boolean;
  onSignIn: () => void;
  onNavigate: (path: string) => void;
}

const FEATURES = [
  {
    title: '3-Second Open-Box Capture',
    body: 'Snap the open box before taping it shut, pick a color-coded room tag, and dictate or type items in seconds.',
  },
  {
    title: 'Offline "Where Is My X?" Search',
    body: 'Search "Wi-Fi router", "meds", or "chargers" on moving day — even before internet is turned on in your new home.',
  },
  {
    title: 'Printable QR Labels & Master PDF',
    body: 'Print numbered QR room labels with Night 1, Fragile, and High-Value badges plus a Printable Master Inventory PDF.',
  },
  {
    title: 'Role-Scoped Mover & Household Links',
    body: 'Share a zero-login Mover link showing room routing and live Loaded → Unloaded check-offs with missing-box alerts — while hiding private item lists.',
  },
  {
    title: 'SHA-256 Damage Claim Proof',
    body: 'Auto-fingerprint pre-move photos of TVs and fragile furniture with SHA-256 + UTC timestamps, and export a Certified Damage Claim PDF.',
  },
  {
    title: 'Countdown Checklist & BazaarNet Bridge',
    body: 'Export your moving timeline to your phone calendar (.ics) and send declutter items straight to BazaarNet before packing.',
  },
];

export function HomePage({ user, signingIn, onSignIn, onNavigate }: HomePageProps) {
  const [quotes, setQuotes] = useState<PegPayQuoteResponse | null>(null);

  useEffect(() => {
    api.getPassQuotes().then(setQuotes).catch(() => {});
  }, []);

  return (
    <div className="stack">
      <section className="hero-card">
        <span className="hero-eyebrow">Moving-Day Command Center &amp; Damage Claim Proof</span>
        <h1>Never cut open 14 boxes looking for your Wi-Fi router or meds on Night 1.</h1>
        <p>
          Snap every open box in 3 seconds, search any item offline on moving day, hand movers a live room-routing check-off link, and back up fragile items with SHA-256 photo proof.
        </p>
        <div className="hero-actions">
          {user ? (
            <button type="button" className="btn btn-amber" onClick={() => onNavigate('/app')}>
              Open My MoveBox ({user.boxCount} boxes)
            </button>
          ) : (
            <button type="button" className="btn btn-amber" onClick={onSignIn} disabled={signingIn}>
              {signingIn ? 'Connecting to Pi…' : 'Sign in with Pi'}
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={() => onNavigate('/pass')}>
            View Move Pass Tiers
          </button>
        </div>
      </section>

      <section aria-labelledby="features-heading" className="stack">
        <h2 id="features-heading">Built for the chaos of moving day</h2>
        <div className="grid-3">
          {FEATURES.map((f) => (
            <article key={f.title} className="card">
              <h3>{f.title}</h3>
              <p className="muted small">{f.body}</p>
            </article>
          ))}
        </div>
      </section>

      <section aria-labelledby="pricing-preview-heading" className="card stack">
        <div className="row-between">
          <div>
            <h2 id="pricing-preview-heading">Simple one-time Pi pricing</h2>
            <p className="muted small">
              Start free with up to 10 boxes. Unlock unlimited boxes, QR label PDFs, mover links, and certified damage claims in Pi — no subscription traps.
            </p>
          </div>
          <span className="badge badge-neutral">Powered by PegPay</span>
        </div>

        <div className="grid-3">
          {(quotes?.tiers || []).slice(0, 3).map((tier) => (
            <div key={tier.id} className="card" style={{ background: 'var(--bg)' }}>
              <div className="row-between">
                <h3>{tier.name}</h3>
                {tier.badge && <span className="badge badge-warn">{tier.badge}</span>}
              </div>
              <p style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--teal)', margin: '6px 0' }}>
                {tier.piAmount === 0 ? '0 Pi' : `${tier.pricePi} Pi`}
              </p>
              <p className="muted small">{tier.cadence} — {tier.summary}</p>
            </div>
          ))}
        </div>

        <div className="row-between">
          <span className="muted small">
            Non-custodial Pi settlement via PegPay.{quotes?.rateSource === 'fallback' ? ' Showing estimated Pi quote; live rate locks at checkout.' : ''}
          </span>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onNavigate('/pass')}>
            Compare all 5 tiers
          </button>
        </div>
      </section>
    </div>
  );
}
