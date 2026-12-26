import { useEffect, useState } from 'react';
import { api, downloadProtectedFile } from '../lib/api';
import { buildBazaarNetBrowseUrl, buildBazaarNetSellUrl } from '../../shared/routes';
import { ROOMS, type ChecklistItemRecord, type DeclutterItemRecord, type RoomName, type UserProfile } from '../../shared/types';

interface ChecklistPageProps {
  user: UserProfile;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onRefreshUser: () => void;
}

export function ChecklistPage({ user, onNotify, onRefreshUser }: ChecklistPageProps) {
  const [items, setItems] = useState<ChecklistItemRecord[]>([]);
  const [declutter, setDeclutter] = useState<DeclutterItemRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [moveTitle, setMoveTitle] = useState(user.moveTitle);
  const [moveDate, setMoveDate] = useState(user.moveDate || '');
  const [savingMove, setSavingMove] = useState(false);

  const [declutterTitle, setDeclutterTitle] = useState('');
  const [declutterRoom, setDeclutterRoom] = useState<RoomName>('Living Room');
  const [declutterPi, setDeclutterPi] = useState('25');

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getChecklist();
      setItems(res.items);
      setDeclutter(res.declutter);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load checklist.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleSaveMove = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingMove(true);
    try {
      await api.updateMoveSettings({ moveTitle, moveDate: moveDate || null });
      onRefreshUser();
      onNotify('Saved move title & target date.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update move settings', 'error');
    } finally {
      setSavingMove(false);
    }
  };

  const handleToggle = async (item: ChecklistItemRecord) => {
    try {
      const res = await api.toggleChecklistItem(item.id, !item.completed);
      setItems((prev) => prev.map((it) => (it.id === item.id ? res.item : it)));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not update item', 'error');
    }
  };

  const handleExportIcs = async () => {
    try {
      await downloadProtectedFile('/api/checklist/export.ics', 'movebox-countdown.ics');
      onNotify('Exported Moving Countdown Calendar (.ics)!', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Calendar export failed', 'error');
    }
  };

  const handleAddDeclutter = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!declutterTitle.trim()) return;
    try {
      const res = await api.createDeclutterItem({
        title: declutterTitle.trim(),
        room: declutterRoom,
        estimatedPi: Number(declutterPi || 0),
      });
      setDeclutter((prev) => [res.item, ...prev]);
      setDeclutterTitle('');
      onNotify(`Added "${res.item.title}" to BazaarNet Declutter list.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not add declutter item', 'error');
    }
  };

  const doneCount = items.filter((i) => i.completed).length;
  const pct = items.length > 0 ? Math.round((doneCount / items.length) * 100) : 0;
  const totalDeclutterPi = declutter.reduce((acc, d) => acc + d.estimatedPi, 0);

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <h1>Moving Countdown &amp; BazaarNet Declutter</h1>
          <p className="muted">Stay ahead of utilities, mail forwarding, and records — and sell what you don&apos;t want to pack.</p>
        </div>
        <button type="button" className="btn btn-amber" onClick={handleExportIcs}>
          Export Calendar (.ics)
        </button>
      </div>

      {/* Move Date & Title */}
      <section className="card stack" aria-labelledby="move-date-heading">
        <h2 id="move-date-heading">Move Target Date</h2>
        <form className="grid-3" onSubmit={handleSaveMove}>
          <div className="field">
            <label htmlFor="move-title-input">Move Title</label>
            <input id="move-title-input" type="text" value={moveTitle} onChange={(e) => setMoveTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="move-date-input">Moving Day Date</label>
            <input id="move-date-input" type="date" value={moveDate} onChange={(e) => setMoveDate(e.target.value)} />
          </div>
          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary" disabled={savingMove}>
              {savingMove ? 'Saving…' : 'Save Move Date'}
            </button>
          </div>
        </form>
      </section>

      {/* Countdown Checklist */}
      <section className="card stack" aria-labelledby="countdown-heading">
        <div className="row-between">
          <h2 id="countdown-heading">Countdown Milestones</h2>
          <span className="badge badge-success">{doneCount} / {items.length} done ({pct}%)</span>
        </div>
        <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Checklist completion">
          <div className="progress-fill" style={{ width: `${pct}%` }} />
        </div>

        {loading ? (
          <div className="skeleton" style={{ height: 140 }} />
        ) : error ? (
          <div className="state-panel stack" role="alert">
            <p className="muted">{error}</p>
            <div><button type="button" className="btn btn-primary" onClick={load}>Retry</button></div>
          </div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            {items.map((item) => (
              <label
                key={item.id}
                className="row-between"
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: item.completed ? '#F0FDF4' : '#FFFFFF',
                  cursor: 'pointer',
                  minHeight: 48,
                }}
              >
                <span className="row" style={{ flex: 1 }}>
                  <input
                    type="checkbox"
                    checked={item.completed}
                    onChange={() => handleToggle(item)}
                    style={{ width: 20, height: 20 }}
                  />
                  <span style={{ textDecoration: item.completed ? 'line-through' : 'none' }}>{item.title}</span>
                </span>
                <span className="badge badge-neutral">{item.milestone}</span>
              </label>
            ))}
          </div>
        )}
      </section>

      {/* BazaarNet Declutter Bridge */}
      <section className="card stack" aria-labelledby="declutter-heading">
        <div className="row-between">
          <div>
            <h2 id="declutter-heading">BazaarNet Declutter Bridge</h2>
            <p className="muted small">Don&apos;t pay to move things you no longer need. List them on BazaarNet in 1 tap.</p>
          </div>
          <span className="badge badge-warn">Est. Value: {totalDeclutterPi.toFixed(2)} Pi</span>
        </div>

        <form className="grid-3" onSubmit={handleAddDeclutter}>
          <div className="field">
            <label htmlFor="declutter-title">Item to Sell Before Moving</label>
            <input
              id="declutter-title"
              type="text"
              value={declutterTitle}
              onChange={(e) => setDeclutterTitle(e.target.value)}
              placeholder="e.g., IKEA Bookshelf, Espresso Machine"
              required
            />
          </div>
          <div className="field">
            <label htmlFor="declutter-room">Room</label>
            <select id="declutter-room" value={declutterRoom} onChange={(e) => setDeclutterRoom(e.target.value as RoomName)}>
              {ROOMS.map((r) => (
                <option key={r.id} value={r.id}>{r.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="declutter-pi">Estimated Value (Pi)</label>
            <input id="declutter-pi" type="number" min="0" step="1" value={declutterPi} onChange={(e) => setDeclutterPi(e.target.value)} />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <button type="submit" className="btn btn-primary">Add to Declutter List</button>
          </div>
        </form>

        {declutter.length === 0 ? (
          <p className="muted small">No declutter items yet. Add anything you want to sell before moving day.</p>
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            {declutter.map((d) => (
              <div key={d.id} className="row-between" style={{ padding: 12, border: '1px solid var(--border)', borderRadius: 10 }}>
                <div>
                  <strong>{d.title}</strong>
                  <div className="muted small">{d.room} • Est. {d.estimatedPi.toFixed(2)} Pi</div>
                </div>
                <div className="row">
                  <a
                    href={buildBazaarNetSellUrl(d.title)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-amber btn-sm"
                  >
                    Sell on BazaarNet
                  </a>
                  <a
                    href={buildBazaarNetBrowseUrl(d.title)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-outline btn-sm"
                  >
                    Check Prices
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
