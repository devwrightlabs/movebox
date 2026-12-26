import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { payForPassWithPi } from '../lib/pi';
import type { PassTierId, PegPayQuoteResponse, UserProfile } from '../../shared/types';

interface PassPageProps {
  user: UserProfile | null;
  onSignIn: () => void;
  onRefreshUser: () => void;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PassPage({ user, onSignIn, onRefreshUser, onNotify }: PassPageProps) {
  const [quotes, setQuotes] = useState<PegPayQuoteResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyTier, setBusyTier] = useState<PassTierId | null>(null);

  const loadQuotes = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getPassQuotes();
      setQuotes(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not fetch PegPay Pi pricing.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadQuotes();
  }, []);

  const handleCheckout = async (tierId: PassTierId, tierName: string, piAmount: number) => {
    if (!user) {
      onSignIn();
      return;
    }
    setBusyTier(tierId);
    try {
      await payForPassWithPi({
        tier: tierId,
        tierName,
        amountPi: piAmount,
        approve: async (paymentId) => {
          await api.approvePassPayment(paymentId, tierId);
        },
        complete: async (paymentId, txid) => {
          await api.completePassPayment(paymentId, txid, tierId);
        },
      });
      onRefreshUser();
      onNotify(`Unlocked ${tierName}! Thank you for using MoveBox.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Payment did not complete.', 'error');
    } finally {
      setBusyTier(null);
    }
  };

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <h1>MoveBox Pass Tiers</h1>
          <p className="muted">
            Non-custodial Pi-only checkout. Pay once for your move — zero recurring subscriptions.
          </p>
        </div>
        <span className="badge badge-neutral">Powered by PegPay</span>
      </div>

      {quotes?.rateSource === 'fallback' && (
        <div className="alert alert-info" role="status">
          <span>Showing estimated Pi amounts based on fallback reference rate. Live PegPay checkout rate locks when you confirm in Pi Wallet.</span>
        </div>
      )}

      {loading ? (
        <div className="grid-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="card skeleton" style={{ height: 260 }} />
          ))}
        </div>
      ) : error || !quotes ? (
        <div className="state-panel stack" role="alert">
          <p className="muted">{error || 'Unable to load pricing.'}</p>
          <div>
            <button type="button" className="btn btn-primary" onClick={loadQuotes}>Retry</button>
          </div>
        </div>
      ) : (
        <div className="grid-3">
          {quotes.tiers.map((tier) => {
            const isCurrent = user?.passTier === tier.id;
            return (
              <article key={tier.id} className="card stack" style={{ justifyContent: 'space-between' }}>
                <div className="stack" style={{ gap: 10 }}>
                  <div className="row-between">
                    <h2>{tier.name}</h2>
                    {tier.badge && <span className="badge badge-warn">{tier.badge}</span>}
                  </div>
                  <div style={{ fontSize: '1.6rem', fontWeight: 800, color: 'var(--teal)' }}>
                    {tier.piAmount === 0 ? '0 Pi' : `${tier.pricePi} Pi`}
                  </div>
                  <p className="muted small" style={{ margin: 0 }}>{tier.cadence} • {tier.summary}</p>
                  <ul className="small" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {tier.features.map((f) => (
                      <li key={f} style={{ marginBottom: 4 }}>{f}</li>
                    ))}
                  </ul>
                </div>

                <div style={{ paddingTop: 12 }}>
                  {tier.id === 'free' ? (
                    <span className="badge badge-success">{isCurrent ? 'Current Plan' : 'Included Free'}</span>
                  ) : isCurrent ? (
                    <span className="badge badge-success">Active on your account</span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-full"
                      disabled={busyTier !== null}
                      onClick={() => handleCheckout(tier.id, tier.name, tier.piAmount)}
                    >
                      {busyTier === tier.id ? 'Opening Pi Wallet…' : `Unlock for ${tier.pricePi} Pi`}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
