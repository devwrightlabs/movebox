import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api } from '../lib/api';
import type { ShareLinkRecord, ShareRole } from '../../shared/types';

interface SharePageProps {
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function SharePage({ onNotify }: SharePageProps) {
  const [links, setLinks] = useState<ShareLinkRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [role, setRole] = useState<ShareRole>('mover');
  const [allowCheckoff, setAllowCheckoff] = useState(true);
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);

  // Zero-Custody Mover/Helper Tip Card state (NEVER routed through DevWright app wallet!)
  const [tipRecipient, setTipRecipient] = useState('');
  const [tipAmountPi, setTipAmountPi] = useState('10');
  const [tipNote, setTipNote] = useState('Thanks for careful unloading!');
  const [tipQrUrl, setTipQrUrl] = useState<string | null>(null);

  const loadLinks = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listShareLinks();
      setLinks(res.links);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load share links.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadLinks();
  }, []);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const res = await api.createShareLink({
        role,
        allowCheckoff,
        label: label.trim() || (role === 'mover' ? 'Mover Crew Link' : 'Household Family Link'),
      });
      setLinks((prev) => [res.link, ...prev]);
      setLabel('');
      onNotify(`Created ${role} share link!`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not create link', 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await api.revokeShareLink(id);
      setLinks((prev) => prev.filter((l) => l.id !== id));
      onNotify('Share link revoked.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not revoke link', 'error');
    }
  };

  const copyLink = async (link: ShareLinkRecord) => {
    const url = `${window.location.origin}/${link.role}/${link.token}`;
    try {
      await navigator.clipboard.writeText(url);
      onNotify('Share URL copied to clipboard!', 'success');
    } catch {
      onNotify(url, 'info');
    }
  };

  const handleGenerateTipCard = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = tipRecipient.trim().replace(/^@+/, '');
    if (!cleanUser) {
      onNotify('Enter the mover or helper Pi username first.', 'error');
      return;
    }
    const payload = `pi://pay?recipient=@${cleanUser}&amount=${encodeURIComponent(tipAmountPi)}&memo=${encodeURIComponent(tipNote || 'MoveBox helper tip')}`;
    const dataUrl = await QRCode.toDataURL(payload, { width: 200, margin: 1 });
    setTipQrUrl(dataUrl);
    onNotify(`Generated zero-custody direct tip card for @${cleanUser}.`, 'success');
  };

  return (
    <div className="stack">
      <div>
        <h1>Shared Household &amp; Mover Mode</h1>
        <p className="muted">
          Create zero-login guest links with strict role scoping. Revoke any link immediately after moving day.
        </p>
      </div>

      <section className="card stack" aria-labelledby="create-link-heading">
        <h2 id="create-link-heading">Create a Guest Share Link</h2>
        <form className="stack" onSubmit={handleCreate}>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="share-role">Access Scope</label>
              <select id="share-role" value={role} onChange={(e) => setRole(e.target.value as ShareRole)}>
                <option value="mover">Mover Scope (Room routing + Heavy/Fragile warnings only — hides private items)</option>
                <option value="household">Household Scope (Full item list, open-box photos &amp; Open-First queue)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="share-label">Link Label</label>
              <input
                id="share-label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g., Moving Truck Crew or Partner & Family"
              />
            </div>
          </div>

          <label className="row" style={{ cursor: 'pointer', minHeight: 44 }}>
            <input
              type="checkbox"
              checked={allowCheckoff}
              onChange={(e) => setAllowCheckoff(e.target.checked)}
              style={{ width: 20, height: 20 }}
            />
            <span>Allow live Loaded on Truck → Unloaded in Room check-offs</span>
          </label>

          <button type="submit" className="btn btn-primary" disabled={creating}>
            {creating ? 'Creating link…' : 'Generate Share Link'}
          </button>
        </form>
      </section>

      <section className="stack" aria-labelledby="active-links-heading">
        <h2 id="active-links-heading">Active Guest Links ({links.length})</h2>
        {loading ? (
          <div className="card skeleton" style={{ height: 100 }} />
        ) : error ? (
          <div className="state-panel stack" role="alert">
            <p className="muted">{error}</p>
            <div>
              <button type="button" className="btn btn-primary" onClick={loadLinks}>Retry</button>
            </div>
          </div>
        ) : links.length === 0 ? (
          <div className="state-panel">
            <h3>No active share links</h3>
            <p className="muted">Generate a Mover link for your crew or a Household link for family above.</p>
          </div>
        ) : (
          <div className="stack">
            {links.map((link) => {
              const fullUrl = `${window.location.origin}/${link.role}/${link.token}`;
              return (
                <article key={link.id} className="card stack" style={{ gap: 10 }}>
                  <div className="row-between">
                    <div className="row">
                      <h3>{link.label}</h3>
                      <span className={link.role === 'mover' ? 'badge badge-warn' : 'badge badge-success'}>
                        {link.role === 'mover' ? 'Mover Scope (Items Hidden)' : 'Household Scope (Full Items)'}
                      </span>
                      <span className="badge badge-neutral">
                        {link.allowCheckoff ? 'Live check-offs ON' : 'Read-only'}
                      </span>
                    </div>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => handleRevoke(link.id)}>
                      Revoke
                    </button>
                  </div>
                  <div className="mono-hash">{fullUrl}</div>
                  <div className="row">
                    <button type="button" className="btn btn-primary btn-sm" onClick={() => copyLink(link)}>
                      Copy Link
                    </button>
                    <a href={fullUrl} className="btn btn-outline btn-sm">
                      Open Guest View
                    </a>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Zero-Custody Helper / Mover Tip Card */}
      <section className="card stack" aria-labelledby="tip-heading">
        <div>
          <h2 id="tip-heading">Zero-Custody Helper / Mover Tip Card</h2>
          <p className="muted small">
            Generate a direct peer-to-peer payment-request card for your helper&apos;s own Pi wallet. MoveBox never holds, routes, or splits tips.
          </p>
        </div>
        <form className="grid-3" onSubmit={handleGenerateTipCard}>
          <div className="field">
            <label htmlFor="tip-user">Helper Pi Username</label>
            <input
              id="tip-user"
              type="text"
              value={tipRecipient}
              onChange={(e) => setTipRecipient(e.target.value)}
              placeholder="@helper_username"
            />
          </div>
          <div className="field">
            <label htmlFor="tip-amount">Suggested Tip (Pi)</label>
            <input
              id="tip-amount"
              type="number"
              min="0"
              step="0.5"
              value={tipAmountPi}
              onChange={(e) => setTipAmountPi(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="tip-note">Receipt Note (local only)</label>
            <input
              id="tip-note"
              type="text"
              value={tipNote}
              onChange={(e) => setTipNote(e.target.value)}
              placeholder="Thanks for careful unloading!"
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <button type="submit" className="btn btn-outline">
              Generate Direct Tip QR Card
            </button>
          </div>
        </form>

        {tipQrUrl && (
          <div className="card row" style={{ background: 'var(--bg)' }}>
            <img src={tipQrUrl} alt="Direct peer-to-peer Pi tip QR code" style={{ width: 132, height: 132, borderRadius: 8 }} />
            <div className="stack" style={{ gap: 4 }}>
              <strong>Direct Tip to @{tipRecipient.trim().replace(/^@+/, '')}</strong>
              <span className="small">Suggested amount: {tipAmountPi} Pi</span>
              <span className="muted small">Note: {tipNote}</span>
              <span className="badge badge-neutral">Zero-custody — pay directly in Pi Wallet</span>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
