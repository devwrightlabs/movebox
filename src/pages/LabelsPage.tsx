import { useEffect, useState } from 'react';
import { api, downloadProtectedFile } from '../lib/api';
import { PRIORITY_TAGS, ROOMS, type BoxRecord } from '../../shared/types';

interface LabelsPageProps {
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function LabelsPage({ onNotify }: LabelsPageProps) {
  const [boxes, setBoxes] = useState<BoxRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingLabels, setDownloadingLabels] = useState(false);
  const [downloadingInventory, setDownloadingInventory] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listBoxes();
      setBoxes(res.boxes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load boxes.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleDownloadQrLabels = async () => {
    setDownloadingLabels(true);
    try {
      await downloadProtectedFile('/api/labels/pdf', 'movebox-qr-labels.pdf');
      onNotify('Downloaded Printable QR Box Labels PDF!', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Label PDF download failed', 'error');
    } finally {
      setDownloadingLabels(false);
    }
  };

  const handleDownloadInventory = async () => {
    setDownloadingInventory(true);
    try {
      await downloadProtectedFile('/api/inventory/pdf', 'movebox-master-inventory.pdf');
      onNotify('Downloaded Printable Master Inventory PDF!', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Inventory PDF download failed', 'error');
    } finally {
      setDownloadingInventory(false);
    }
  };

  return (
    <div className="stack">
      <div>
        <h1>Printable QR Labels &amp; Master Inventory</h1>
        <p className="muted">
          Print color-coded QR box labels so anyone can scan to peek inside without cutting tape, plus an offline Printable Master Inventory PDF for when the new home has no Wi-Fi.
        </p>
      </div>

      <section className="grid-2">
        <div className="card stack">
          <h2>Printable QR Box Labels PDF</h2>
          <p className="muted small">
            6 labels per US Letter sheet with room color bar, scannable QR peek code, Night 1 / Fragile / High-Value / Storage badges, and item preview.
          </p>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleDownloadQrLabels}
            disabled={downloadingLabels}
          >
            {downloadingLabels ? 'Generating QR Labels PDF…' : 'Download QR Label Sheet PDF'}
          </button>
        </div>

        <div className="card stack">
          <h2>Printable Master Inventory PDF</h2>
          <p className="muted small">
            Complete room-by-room paper backup of every box, priority badge, move status, and item list — zero internet needed on moving day.
          </p>
          <button
            type="button"
            className="btn btn-amber"
            onClick={handleDownloadInventory}
            disabled={downloadingInventory}
          >
            {downloadingInventory ? 'Generating Master Inventory…' : 'Download Master Inventory PDF'}
          </button>
        </div>
      </section>

      <section className="stack" aria-labelledby="preview-heading">
        <h2 id="preview-heading">Label Preview ({boxes.length} boxes)</h2>
        {loading ? (
          <div className="grid-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="card skeleton" style={{ height: 140 }} />
            ))}
          </div>
        ) : error ? (
          <div className="state-panel stack" role="alert">
            <p className="muted">{error}</p>
            <div>
              <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
            </div>
          </div>
        ) : boxes.length === 0 ? (
          <div className="state-panel">
            <h3>No boxes to label yet</h3>
            <p className="muted">Pack your first box on the Boxes tab to preview and print QR labels.</p>
          </div>
        ) : (
          <div className="grid-3">
            {boxes.map((box) => {
              const roomSpec = ROOMS.find((r) => r.id === box.room) || ROOMS[0];
              return (
                <div key={box.id} className="card stack" style={{ borderTop: `6px solid ${roomSpec.color}`, gap: 8 }}>
                  <div className="row-between">
                    <strong>{box.boxCode}</strong>
                    <span className="badge" style={{ color: roomSpec.color, background: roomSpec.bg }}>{box.room}</span>
                  </div>
                  <div className="row">
                    {box.priorities.map((p) => {
                      const spec = PRIORITY_TAGS.find((t) => t.id === p);
                      return (
                        <span key={p} className="badge" style={{ color: spec?.color, background: spec?.bg }}>
                          {spec?.short || p}
                        </span>
                      );
                    })}
                    {box.isHeavy && <span className="badge badge-danger">HEAVY</span>}
                  </div>
                  <p className="muted small" style={{ margin: 0 }}>
                    {box.items.length > 0 ? box.items.slice(0, 6).join(', ') : 'Scan QR to peek inside'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
