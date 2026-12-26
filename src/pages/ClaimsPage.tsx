import { useEffect, useState } from 'react';
import { api, compressImageFile, downloadProtectedFile, sha256Bytes } from '../lib/api';
import type { ConditionProofRecord } from '../../shared/types';

interface ClaimsPageProps {
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function ClaimsPage({ onNotify }: ClaimsPageProps) {
  const [proofs, setProofs] = useState<ConditionProofRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Pre-move proof form
  const [itemName, setItemName] = useState('');
  const [boxCode, setBoxCode] = useState('');
  const [declaredValuePi, setDeclaredValuePi] = useState('50');
  const [preNotes, setPreNotes] = useState('');
  const [prePhotoKey, setPrePhotoKey] = useState<string | null>(null);
  const [prePhotoUrl, setPrePhotoUrl] = useState<string | null>(null);
  const [preSha256, setPreSha256] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);

  // Damage modal / inline log state
  const [damageTargetId, setDamageTargetId] = useState<string | null>(null);
  const [damageNotes, setDamageNotes] = useState('');
  const [damagePhotoKey, setDamagePhotoKey] = useState<string | null>(null);
  const [damageSha256, setDamageSha256] = useState<string | null>(null);

  const loadProofs = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listClaims();
      setProofs(res.proofs);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load condition proofs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadProofs();
  }, []);

  const handlePrePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const compressed = await compressImageFile(file);
      const uploaded = await api.uploadPhoto({ base64: compressed.base64, contentType: compressed.contentType });
      setPrePhotoKey(uploaded.key);
      setPrePhotoUrl(uploaded.url);
      setPreSha256(uploaded.sha256);
      onNotify('Pre-move photo uploaded & SHA-256 fingerprinted.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Photo upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleCreateProof = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!itemName.trim()) {
      onNotify('Enter the fragile or high-value item name.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      // If user logs a condition record without attaching a file yet, hash the timestamped condition text deterministically
      let digest = preSha256;
      if (!digest) {
        const fallbackBytes = new TextEncoder().encode(`${itemName.trim()}|${boxCode.trim()}|${preNotes.trim()}|${new Date().toISOString()}`);
        digest = await sha256Bytes(fallbackBytes);
      }
      const res = await api.createClaimProof({
        itemName: itemName.trim(),
        boxCode: boxCode.trim(),
        declaredValuePi: Number(declaredValuePi || 0),
        preNotes: preNotes.trim(),
        prePhotoKey,
        prePhotoSha256: digest,
      });
      setProofs((prev) => [res.proof, ...prev]);
      setItemName('');
      setBoxCode('');
      setPreNotes('');
      setPrePhotoKey(null);
      setPrePhotoUrl(null);
      setPreSha256('');
      onNotify(`Recorded SHA-256 pre-move proof for ${res.proof.itemName}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save proof', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePostDamagePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const compressed = await compressImageFile(file);
      const uploaded = await api.uploadPhoto({ base64: compressed.base64, contentType: compressed.contentType });
      setDamagePhotoKey(uploaded.key);
      setDamageSha256(uploaded.sha256);
      onNotify('Post-move damage photo fingerprinted.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Damage photo failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleSubmitDamage = async (proofId: string) => {
    if (!damageNotes.trim()) {
      onNotify('Describe the damage first.', 'error');
      return;
    }
    try {
      const res = await api.logDamage(proofId, {
        postNotes: damageNotes.trim(),
        postPhotoKey: damagePhotoKey,
        postPhotoSha256: damageSha256,
      });
      setProofs((prev) => prev.map((p) => (p.id === proofId ? res.proof : p)));
      setDamageTargetId(null);
      setDamageNotes('');
      setDamagePhotoKey(null);
      setDamageSha256(null);
      onNotify('Post-move damage logged with SHA-256 timestamp.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not log damage', 'error');
    }
  };

  const handleExportPdf = async () => {
    setExporting(true);
    try {
      await downloadProtectedFile('/api/claims/pdf', 'movebox-certified-damage-claim.pdf');
      onNotify('Exported Certified Moving Damage Claim PDF!', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Claim PDF export failed', 'error');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <h1>Pre-Move Condition &amp; Damage Claim Engine</h1>
          <p className="muted">
            Fingerprint TVs, furniture, and fragile heirlooms with SHA-256 + UTC timestamps before movers touch them.
          </p>
        </div>
        <button type="button" className="btn btn-amber" onClick={handleExportPdf} disabled={exporting}>
          {exporting ? 'Exporting PDF…' : 'Export Certified Claim PDF'}
        </button>
      </div>

      <section className="card stack" aria-labelledby="record-proof-heading">
        <h2 id="record-proof-heading">Record Pre-Move Condition Proof</h2>
        <form className="stack" onSubmit={handleCreateProof}>
          <div className="grid-3">
            <div className="field">
              <label htmlFor="claim-item">Item Name</label>
              <input
                id="claim-item"
                type="text"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="e.g., 65-inch OLED TV, Glass Dining Table"
                required
              />
            </div>
            <div className="field">
              <label htmlFor="claim-box">Box # (optional)</label>
              <input
                id="claim-box"
                type="text"
                value={boxCode}
                onChange={(e) => setBoxCode(e.target.value)}
                placeholder="BOX-004"
              />
            </div>
            <div className="field">
              <label htmlFor="claim-val">Declared Value (Pi)</label>
              <input
                id="claim-val"
                type="number"
                min="0"
                step="0.5"
                value={declaredValuePi}
                onChange={(e) => setDeclaredValuePi(e.target.value)}
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="claim-photo">Pre-Move Photo (auto SHA-256 hashed)</label>
              <input id="claim-photo" type="file" accept="image/*" capture="environment" onChange={handlePrePhoto} disabled={uploading} />
            </div>
            <div className="field">
              <label htmlFor="claim-notes">Pre-Move Condition Notes</label>
              <input
                id="claim-notes"
                type="text"
                value={preNotes}
                onChange={(e) => setPreNotes(e.target.value)}
                placeholder="Zero scratches, corners intact, powers on cleanly"
              />
            </div>
          </div>

          {prePhotoUrl && (
            <div className="row">
              <img src={prePhotoUrl} alt="Pre-move condition preview" style={{ width: 88, height: 64, objectFit: 'cover', borderRadius: 8 }} />
              <div className="mono-hash">SHA-256: {preSha256}</div>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={submitting || uploading}>
            {submitting ? 'Fingerprinting…' : 'Save SHA-256 Pre-Move Proof'}
          </button>
        </form>
      </section>

      <section className="stack" aria-labelledby="proofs-list-heading">
        <h2 id="proofs-list-heading">Timestamped Proofs ({proofs.length})</h2>
        {loading ? (
          <div className="card skeleton" style={{ height: 140 }} />
        ) : error ? (
          <div className="state-panel stack" role="alert">
            <p className="muted">{error}</p>
            <div>
              <button type="button" className="btn btn-primary" onClick={loadProofs}>Retry</button>
            </div>
          </div>
        ) : proofs.length === 0 ? (
          <div className="state-panel">
            <h3>No condition proofs recorded yet</h3>
            <p className="muted">Snap pre-move photos of TVs, furniture, and dishes before loading the truck.</p>
          </div>
        ) : (
          <div className="stack">
            {proofs.map((proof) => (
              <article key={proof.id} className="card stack" style={{ gap: 10 }}>
                <div className="row-between">
                  <div>
                    <h3>
                      {proof.itemName} {proof.boxCode && <span className="muted">({proof.boxCode})</span>}
                    </h3>
                    <span className="muted small">Declared Value: {proof.declaredValuePi.toFixed(2)} Pi</span>
                  </div>
                  <span className={proof.damaged ? 'badge badge-danger' : 'badge badge-success'}>
                    {proof.damaged ? 'DAMAGE LOGGED' : 'INTACT PRE-MOVE'}
                  </span>
                </div>

                {proof.prePhotoUrl && (
                  <img src={proof.prePhotoUrl} alt={`Pre-move photo of ${proof.itemName}`} className="box-thumb" style={{ maxWidth: 280 }} />
                )}

                <div className="mono-hash">
                  Pre-Move UTC: {proof.preCapturedAt}
                  <br />
                  SHA-256: {proof.prePhotoSha256}
                </div>
                {proof.preNotes && <p className="small" style={{ margin: 0 }}>Pre-Move: {proof.preNotes}</p>}

                {proof.damaged ? (
                  <div className="alert alert-danger stack" style={{ alignItems: 'stretch' }}>
                    <strong>Post-Move Damage Recorded ({proof.postCapturedAt})</strong>
                    <span>{proof.postNotes}</span>
                    {proof.postPhotoSha256 && <div className="mono-hash">Post SHA-256: {proof.postPhotoSha256}</div>}
                  </div>
                ) : damageTargetId === proof.id ? (
                  <div className="card stack" style={{ background: 'var(--bg)' }}>
                    <div className="field">
                      <label htmlFor={`dmg-notes-${proof.id}`}>Describe Post-Move Damage</label>
                      <input
                        id={`dmg-notes-${proof.id}`}
                        type="text"
                        value={damageNotes}
                        onChange={(e) => setDamageNotes(e.target.value)}
                        placeholder="e.g., Cracked top-right corner after truck unload"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`dmg-photo-${proof.id}`}>Post-Move Damage Photo (optional)</label>
                      <input id={`dmg-photo-${proof.id}`} type="file" accept="image/*" capture="environment" onChange={handlePostDamagePhoto} />
                    </div>
                    <div className="row">
                      <button type="button" className="btn btn-danger btn-sm" onClick={() => handleSubmitDamage(proof.id)}>
                        Confirm Damage Log
                      </button>
                      <button type="button" className="btn btn-outline btn-sm" onClick={() => setDamageTargetId(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <div>
                    <button type="button" className="btn btn-outline btn-sm" onClick={() => setDamageTargetId(proof.id)}>
                      Log Post-Move Damage
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
