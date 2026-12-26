import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { BOX_STATUS_LABELS, PRIORITY_TAGS, ROOMS, type BoxRecord, type MoverBoxView, type ShareRole } from '../../shared/types';

function isFullBox(b: MoverBoxView | BoxRecord): b is BoxRecord {
  return 'items' in b && Array.isArray(b.items);
}

export function PeekPage({ token, boxCode }: { token: string; boxCode: string }) {
  const [data, setData] = useState<{ role: ShareRole; moveTitle: string; box: MoverBoxView | BoxRecord } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    api
      .getPeekBox(token, boxCode)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : 'Box not found'))
      .finally(() => setLoading(false));
  }, [token, boxCode]);

  if (loading) return <div className="card skeleton" style={{ height: 220 }} />;
  if (error || !data) {
    return (
      <div className="state-panel stack" role="alert">
        <h1>QR Box Not Found</h1>
        <p className="muted">{error || 'This box label may have been removed or revoked.'}</p>
      </div>
    );
  }

  const box = data.box;
  const roomSpec = ROOMS.find((r) => r.id === box.room) || ROOMS[0];

  return (
    <div className="card stack" style={{ maxWidth: 560, margin: '0 auto', borderTop: `6px solid ${roomSpec.color}` }}>
      <span className="muted small">QR Scan-to-Peek • {data.moveTitle}</span>
      <div className="row-between">
        <h1>{box.boxCode}</h1>
        <span className="badge" style={{ color: roomSpec.color, background: roomSpec.bg }}>
          {box.room}
        </span>
      </div>

      <div className="row">
        <span className="badge badge-neutral">{BOX_STATUS_LABELS[box.status]}</span>
        {box.priorities.map((p) => {
          const spec = PRIORITY_TAGS.find((t) => t.id === p);
          return (
            <span key={p} className="badge" style={{ color: spec?.color, background: spec?.bg }}>
              {spec?.short || p}
            </span>
          );
        })}
        {box.isHeavy && <span className="badge badge-danger">HEAVY LIFT</span>}
      </div>

      {isFullBox(box) && box.photoUrl && (
        <img src={box.photoUrl} alt={`Open-box photo of ${box.boxCode}`} className="box-thumb" style={{ height: 240 }} />
      )}

      {isFullBox(box) ? (
        <div className="stack" style={{ gap: 6 }}>
          <h2>Inside This Box</h2>
          <p>{box.items.length > 0 ? box.items.join(', ') : 'No item tags recorded.'}</p>
          {box.notes && <p className="muted small">Note: {box.notes}</p>}
        </div>
      ) : (
        <p className="muted">Mover routing view — deliver directly to <strong>{box.room}</strong>.</p>
      )}
    </div>
  );
}
