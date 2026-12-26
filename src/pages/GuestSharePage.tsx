import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import {
  BOX_STATUS_LABELS,
  PRIORITY_TAGS,
  ROOMS,
  type BoxRecord,
  type BoxStatus,
  type MoverBoxView,
  type ShareRole,
} from '../../shared/types';

interface GuestSharePageProps {
  token: string;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function isFullBox(b: MoverBoxView | BoxRecord): b is BoxRecord {
  return 'items' in b && Array.isArray(b.items);
}

export function GuestSharePage({ token, onNotify }: GuestSharePageProps) {
  const [data, setData] = useState<{
    role: ShareRole;
    allowCheckoff: boolean;
    label: string;
    moveTitle: string;
    moveDate: string | null;
    ownerUsername: string;
    boxes: Array<MoverBoxView | BoxRecord>;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roomFilter, setRoomFilter] = useState<string>('all');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getGuestShare(token);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Share link not found or revoked.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, [token]);

  const stats = useMemo(() => {
    const list = data?.boxes || [];
    const total = list.length;
    const loaded = list.filter((b) => b.status === 'loaded').length;
    const unloaded = list.filter((b) => b.status === 'unloaded' || b.status === 'unpacked').length;
    const heavyCount = list.filter((b) => b.isHeavy).length;
    const fragileCount = list.filter((b) => b.priorities.includes('fragile')).length;
    const byRoom = new Map<string, number>();
    for (const b of list) {
      byRoom.set(b.room, (byRoom.get(b.room) || 0) + 1);
    }
    return { total, loaded, unloaded, heavyCount, fragileCount, byRoom: Array.from(byRoom.entries()) };
  }, [data]);

  const visibleBoxes = useMemo(() => {
    const list = data?.boxes || [];
    if (roomFilter === 'all') return list;
    return list.filter((b) => b.room === roomFilter);
  }, [data, roomFilter]);

  const handleCheckoff = async (boxId: string, status: BoxStatus) => {
    try {
      const res = await api.updateGuestBoxStatus(token, boxId, status);
      setData((prev) =>
        prev
          ? {
              ...prev,
              boxes: prev.boxes.map((b) => (b.id === boxId ? res.box : b)),
            }
          : prev,
      );
      onNotify(`${res.box.boxCode} marked ${BOX_STATUS_LABELS[status]}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Check-off failed', 'error');
    }
  };

  if (loading) {
    return (
      <div className="stack">
        <div className="card skeleton" style={{ height: 90 }} />
        <div className="card skeleton" style={{ height: 180 }} />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="state-panel stack" role="alert">
        <h1>Share Link Unavailable</h1>
        <p className="muted">{error || 'This link may have been revoked after the move.'}</p>
        <div>
          <button type="button" className="btn btn-primary" onClick={load}>Retry</button>
        </div>
      </div>
    );
  }

  const pct = stats.total > 0 ? Math.round((stats.unloaded / stats.total) * 100) : 0;

  return (
    <div className="stack">
      <div className="card stack">
        <div className="row-between">
          <div>
            <h1>{data.moveTitle}</h1>
            <p className="muted small">
              Shared by @{data.ownerUsername} • {data.role === 'mover' ? 'Mover Crew View (Private items hidden)' : 'Household View (Full items & photos)'}
            </p>
          </div>
          <span className={data.role === 'mover' ? 'badge badge-warn' : 'badge badge-success'}>
            {data.role === 'mover' ? 'MOVER MODE' : 'HOUSEHOLD MODE'}
          </span>
        </div>

        <div className="row">
          <span className="badge badge-neutral">Total: {stats.total} boxes</span>
          <span className="badge badge-warn">On Truck: {stats.loaded}</span>
          <span className="badge badge-success">Unloaded: {stats.unloaded}</span>
          {stats.fragileCount > 0 && <span className="badge badge-danger">Fragile: {stats.fragileCount}</span>}
          {stats.heavyCount > 0 && <span className="badge badge-danger">Heavy: {stats.heavyCount}</span>}
        </div>

        <div className="stack" style={{ gap: 6 }}>
          <div className="row-between small">
            <strong>Delivery Progress</strong>
            <span>{stats.unloaded} / {stats.total} unloaded ({pct}%)</span>
          </div>
          <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Move delivery progress">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      {/* Missing-Box Alert Banner: flags boxes loaded on truck not yet unloaded */}
      {stats.loaded > 0 && (
        <div className="alert alert-danger" role="alert">
          <div>
            <strong>Missing-Box Check:</strong> {stats.loaded} box{stats.loaded === 1 ? '' : 'es'} currently marked <em>Loaded on Truck</em> and not yet unloaded in destination rooms.
          </div>
        </div>
      )}

      {/* Box counts per room */}
      <section className="card stack" aria-labelledby="room-counts-heading">
        <h2 id="room-counts-heading">Boxes per Room</h2>
        <div className="chip-group">
          <button
            type="button"
            className={roomFilter === 'all' ? 'chip selected' : 'chip'}
            onClick={() => setRoomFilter('all')}
          >
            All ({stats.total})
          </button>
          {stats.byRoom.map(([r, c]) => (
            <button
              key={r}
              type="button"
              className={roomFilter === r ? 'chip selected' : 'chip'}
              onClick={() => setRoomFilter(r)}
            >
              {r} ({c})
            </button>
          ))}
        </div>
      </section>

      <section className="grid-3" aria-label="Shared boxes">
        {visibleBoxes.map((box) => {
          const roomSpec = ROOMS.find((r) => r.id === box.room) || ROOMS[0];
          return (
            <article key={box.id} className="card stack" style={{ borderTop: `5px solid ${roomSpec.color}`, gap: 10 }}>
              <div className="row-between">
                <h3>{box.boxCode}</h3>
                <span className="badge" style={{ color: roomSpec.color, background: roomSpec.bg }}>
                  → {box.room}
                </span>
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
                {box.isHeavy && <span className="badge badge-danger">HEAVY LIFT</span>}
                <span className="badge badge-neutral">{BOX_STATUS_LABELS[box.status]}</span>
              </div>

              {isFullBox(box) && box.photoUrl && (
                <img src={box.photoUrl} alt={`Contents of ${box.boxCode}`} className="box-thumb" />
              )}

              {isFullBox(box) && (
                <p className="small" style={{ margin: 0 }}>
                  {box.items.length > 0 ? box.items.join(', ') : <span className="muted">No items listed</span>}
                </p>
              )}

              {data.allowCheckoff && (
                <div className="row" style={{ marginTop: 'auto' }}>
                  <button
                    type="button"
                    className={box.status === 'loaded' ? 'btn btn-amber btn-sm' : 'btn btn-outline btn-sm'}
                    onClick={() => handleCheckoff(box.id, 'loaded')}
                  >
                    Mark Loaded
                  </button>
                  <button
                    type="button"
                    className={box.status === 'unloaded' ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                    onClick={() => handleCheckoff(box.id, 'unloaded')}
                  >
                    Mark Unloaded
                  </button>
                </div>
              )}
            </article>
          );
        })}
      </section>
    </div>
  );
}
