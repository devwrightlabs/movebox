import { MoveDayPlanner } from '../components/MoveDayPlanner';
import { UnpackChecklist } from '../components/UnpackChecklist';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  api,
  compressImageFile,
  loadOfflineManifest,
  saveOfflineManifest,
} from '../lib/api';
import {
  BOX_STATUS_LABELS,
  PRIORITY_TAGS,
  ROOMS,
  type BoxRecord,
  type BoxStatus,
  type PriorityTagId,
  type RoomName,
  type UserProfile,
} from '../../shared/types';

interface DashboardPageProps {
  user: UserProfile;
  offline: boolean;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onNavigate: (path: string) => void;
  onRefreshUser: () => void;
}

export function DashboardPage({ user, offline, onNotify, onNavigate, onRefreshUser }: DashboardPageProps) {
  const [boxes, setBoxes] = useState<BoxRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingCache, setUsingCache] = useState(false);

  // Search & filters
  const [search, setSearch] = useState('');
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  // 3-Second Open-Box Capture form
  const [room, setRoom] = useState<RoomName>('Kitchen');
  const [itemsText, setItemsText] = useState('');
  const [priorities, setPriorities] = useState<PriorityTagId[]>(['night1']);
  const [isHeavy, setIsHeavy] = useState(false);
  const [storageUnit, setStorageUnit] = useState('');
  const [notes, setNotes] = useState('');
  const [photoKey, setPhotoKey] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoSha256, setPhotoSha256] = useState<string | null>(null);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [listening, setListening] = useState(false);
  const [paywallMsg, setPaywallMsg] = useState<string | null>(null);
  const lastRoomRef = useRef<{ room: RoomName; priorities: PriorityTagId[] } | null>(null);

  const loadBoxes = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listBoxes();
      setBoxes(res.boxes);
      saveOfflineManifest(user.id, res.boxes);
      setUsingCache(false);
    } catch (err) {
      const cached = loadOfflineManifest(user.id);
      if (cached) {
        setBoxes(cached.boxes);
        setUsingCache(true);
      } else {
        setError(err instanceof Error ? err.message : 'Could not load your boxes.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBoxes();
    // Reload when a different account is shown, so its own cache is used.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  const filteredBoxes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return boxes.filter((b) => {
      if (roomFilter !== 'all' && b.room !== roomFilter) return false;
      if (priorityFilter !== 'all' && !b.priorities.includes(priorityFilter as PriorityTagId)) return false;
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (!q) return true;
      return (
        b.boxCode.toLowerCase().includes(q) ||
        b.room.toLowerCase().includes(q) ||
        b.notes.toLowerCase().includes(q) ||
        b.storageUnit.toLowerCase().includes(q) ||
        b.priorities.some((p) => p.toLowerCase().includes(q)) ||
        b.items.some((it) => it.toLowerCase().includes(q))
      );
    });
  }, [boxes, search, roomFilter, priorityFilter, statusFilter]);

  const openFirstSealed = useMemo(
    () => boxes.filter((b) => b.priorities.includes('night1') && b.status !== 'unpacked'),
    [boxes],
  );

  const roomProgress = useMemo(() => {
    const map = new Map<RoomName, { total: number; unpacked: number }>();
    for (const b of boxes) {
      const cur = map.get(b.room) || { total: 0, unpacked: 0 };
      cur.total += 1;
      if (b.status === 'unpacked') cur.unpacked += 1;
      map.set(b.room, cur);
    }
    return Array.from(map.entries());
  }, [boxes]);

  const togglePriority = (id: PriorityTagId) => {
    setPriorities((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(true);
    try {
      const compressed = await compressImageFile(file);
      const uploaded = await api.uploadPhoto({ base64: compressed.base64, contentType: compressed.contentType });
      setPhotoKey(uploaded.key);
      setPhotoUrl(uploaded.url);
      setPhotoSha256(uploaded.sha256);
      onNotify('Open-box photo uploaded & SHA-256 hashed.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Photo upload failed', 'error');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleVoiceDictation = () => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void }; webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void } }).SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void } }).webkitSpeechRecognition;
    if (!SpeechRec) {
      onNotify('Voice dictation is not supported in this browser — type items separated by commas.', 'info');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results?.[0]?.[0]?.transcript?.trim();
      if (transcript) {
        setItemsText((prev) => (prev.trim() ? `${prev.trim()}, ${transcript}` : transcript));
      }
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.start();
  };

  const handleCreateBox = async (e: React.FormEvent) => {
    e.preventDefault();
    setPaywallMsg(null);
    const items = itemsText
      .split(/[,\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    setSubmitting(true);
    try {
      const res = await api.createBox({
        room,
        items,
        priorities,
        isHeavy,
        storageUnit,
        notes,
        photoKey,
        photoSha256,
      });
      const next = [res.box, ...boxes];
      setBoxes(next);
      saveOfflineManifest(user.id, next);
      lastRoomRef.current = { room, priorities };
      setItemsText('');
      setNotes('');
      setStorageUnit('');
      setIsHeavy(false);
      setPhotoKey(null);
      setPhotoUrl(null);
      setPhotoSha256(null);
      onRefreshUser();
      onNotify(`Saved ${res.box.boxCode} (${res.box.room})!`, 'success');
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setPaywallMsg(err.message);
      } else {
        onNotify(err instanceof Error ? err.message : 'Could not save box', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async (boxId: string, status: BoxStatus) => {
    try {
      const res = await api.updateBox(boxId, { status });
      const next = boxes.map((b) => (b.id === boxId ? res.box : b));
      setBoxes(next);
      saveOfflineManifest(user.id, next);
      onNotify(`${res.box.boxCode} marked ${BOX_STATUS_LABELS[status]}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Status update failed', 'error');
      // Let the caller (the planner's Mark loaded button) show the failure on its own card.
      throw err instanceof Error ? err : new Error('Status update failed');
    }
  };

  const handleDeleteBox = async (box: BoxRecord) => {
    try {
      await api.deleteBox(box.id);
      const next = boxes.filter((b) => b.id !== box.id);
      setBoxes(next);
      saveOfflineManifest(user.id, next);
      onRefreshUser();
      onNotify(`Removed ${box.boxCode}.`, 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
  };

  return (
    <div className="stack">
      <div className="row-between">
        <div>
          <h1>{user.moveTitle}</h1>
          <p className="muted small">
            {user.unlimitedBoxes
              ? `${boxes.length} boxes tracked • ${user.passTier.replace('_', ' ')} active`
              : `${boxes.length} / ${user.freeBoxLimit} free boxes used`}
          </p>
        </div>
        <div className="row">
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onNavigate('/labels')}>
            QR Labels &amp; PDFs
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onNavigate('/share')}>
            Share with Movers
          </button>
        </div>
      </div>

      {(offline || usingCache) && (
        <div className="alert alert-warn" role="status">
          <span>
            <strong>Offline Mode:</strong> Searching your cached moving-day manifest ({boxes.length} boxes).
          </span>
        </div>
      )}

      {paywallMsg && (
        <div className="alert alert-warn" role="alert">
          <span>{paywallMsg}</span>
          <button type="button" className="btn btn-amber btn-sm" onClick={() => onNavigate('/pass')}>
            Upgrade with PegPay
          </button>
        </div>
      )}

      <MoveDayPlanner
        boxes={boxes}
        userId={user.id}
        moveDate={user.moveDate}
        onNotify={onNotify}
        offline={offline || usingCache}
        onMarkLoaded={(boxId) => handleStatusChange(boxId, 'loaded')}
      />

      {/* Instant "Where Is My X?" Search */}
      <section className="card stack" aria-labelledby="search-heading">
        <div className="row-between">
          <h2 id="search-heading">Instant &ldquo;Where Is My X?&rdquo; Search</h2>
          {openFirstSealed.length > 0 && (
            <span className="badge badge-warn">{openFirstSealed.length} Night 1 boxes still sealed</span>
          )}
        </div>
        <div className="field">
          <label htmlFor="box-search-input">Search any item, box number, or room</label>
          <input
            id="box-search-input"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Try: Wi-Fi router, meds, chargers, kettle, BOX-001..."
          />
        </div>
        <div className="grid-3">
          <div className="field">
            <label htmlFor="filter-room">Room</label>
            <select id="filter-room" value={roomFilter} onChange={(e) => setRoomFilter(e.target.value)}>
              <option value="all">All rooms</option>
              {ROOMS.map((r) => (
                <option key={r.id} value={r.id}>{r.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="filter-priority">Priority</label>
            <select id="filter-priority" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
              <option value="all">All priorities</option>
              {PRIORITY_TAGS.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="filter-status">Move Status</label>
            <select id="filter-status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="all">All statuses</option>
              {Object.entries(BOX_STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>{v}</option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* 3-Second Open-Box Capture */}
      <section className="card stack" aria-labelledby="capture-heading">
        <div className="row-between">
          <h2 id="capture-heading">3-Second Open-Box Capture</h2>
          {lastRoomRef.current && (
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => {
                if (lastRoomRef.current) {
                  setRoom(lastRoomRef.current.room);
                  setPriorities(lastRoomRef.current.priorities);
                  onNotify(`Copied room (${lastRoomRef.current.room}) & tags from last box.`, 'info');
                }
              }}
            >
              Same as last box
            </button>
          )}
        </div>

        <form className="stack" onSubmit={handleCreateBox}>
          <div className="grid-2">
            <div className="field">
              <label htmlFor="capture-room">Destination Room</label>
              <select id="capture-room" value={room} onChange={(e) => setRoom(e.target.value as RoomName)}>
                {ROOMS.map((r) => (
                  <option key={r.id} value={r.id}>{r.label}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="capture-photo">Open-Box Photo (saved to R2, never DB blobs)</label>
              <input
                id="capture-photo"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoSelect}
                disabled={uploadingPhoto}
              />
            </div>
          </div>

          {photoUrl && (
            <div className="row">
              <img src={photoUrl} alt="Captured open box preview" style={{ width: 96, height: 72, objectFit: 'cover', borderRadius: 8 }} />
              <span className="badge badge-success">Photo uploaded &amp; SHA-256 verified</span>
            </div>
          )}

          <div className="field">
            <div className="row-between">
              <label htmlFor="capture-items">Items inside this box (comma or newline separated)</label>
              <button type="button" className="btn btn-outline btn-sm" onClick={handleVoiceDictation}>
                {listening ? 'Listening…' : 'Voice dictate'}
              </button>
            </div>
            <textarea
              id="capture-items"
              rows={2}
              value={itemsText}
              onChange={(e) => setItemsText(e.target.value)}
              placeholder="Wi-Fi router, phone chargers, meds, coffee kettle, power strip"
            />
          </div>

          <div className="field">
            <span style={{ fontWeight: 700, fontSize: '0.9rem' }}>Priority Badges &amp; Warnings</span>
            <div className="chip-group" role="group" aria-label="Box priority tags">
              {PRIORITY_TAGS.map((tag) => {
                const selected = priorities.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    className={selected ? 'chip selected' : 'chip'}
                    aria-pressed={selected}
                    onClick={() => togglePriority(tag.id)}
                  >
                    {tag.label}
                  </button>
                );
              })}
              <button
                type="button"
                className={isHeavy ? 'chip selected' : 'chip'}
                aria-pressed={isHeavy}
                onClick={() => setIsHeavy((v) => !v)}
              >
                Heavy (2-Person Lift)
              </button>
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label htmlFor="capture-storage">Storage Unit / Shelf (optional)</label>
              <input
                id="capture-storage"
                type="text"
                value={storageUnit}
                onChange={(e) => setStorageUnit(e.target.value)}
                placeholder="e.g., Unit B-14, Back Shelf"
              />
            </div>
            <div className="field">
              <label htmlFor="capture-notes">Quick Note (optional)</label>
              <input
                id="capture-notes"
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., Keep upright — glass lid inside"
              />
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting || uploadingPhoto}>
            {submitting ? 'Saving box…' : 'Save Box to Move Manifest'}
          </button>
        </form>
      </section>

      {/* Room-by-Room Unpacking Progress */}
      {roomProgress.length > 0 && (
        <section className="card stack" aria-labelledby="progress-heading">
          <h2 id="progress-heading">Room-by-Room Unpacking Progress</h2>
          <div className="grid-2">
            {roomProgress.map(([roomName, stats]) => {
              const pct = Math.round((stats.unpacked / Math.max(1, stats.total)) * 100);
              return (
                <div key={roomName} className="stack" style={{ gap: 6 }}>
                  <div className="row-between small">
                    <strong>{roomName}</strong>
                    <span className="muted">
                      {stats.unpacked}/{stats.total} unpacked ({pct}%)
                    </span>
                  </div>
                  <div className="progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${roomName} unpacking progress`}>
                    <div className="progress-fill" style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      <UnpackChecklist
        userId={user.id}
        boxes={boxes}
        loading={loading}
        error={error}
        fromCache={usingCache}
        offline={offline || usingCache}
        onRetry={() => void loadBoxes()}
        onSetStatus={(boxId, status) => handleStatusChange(boxId, status)}
      />

      {/* 4-State Box Manifest */}
      <section className="stack" aria-labelledby="manifest-heading">
        <div className="row-between">
          <h2 id="manifest-heading">Your Boxes ({filteredBoxes.length})</h2>
        </div>

        {loading ? (
          <div className="grid-3" aria-busy="true">
            {[1, 2, 3].map((i) => (
              <div key={i} className="card stack">
                <div className="skeleton" style={{ height: 24, width: '55%' }} />
                <div className="skeleton" style={{ height: 110, width: '100%' }} />
                <div className="skeleton" style={{ height: 18, width: '80%' }} />
              </div>
            ))}
          </div>
        ) : error ? (
          <div className="state-panel stack" role="alert">
            <h3>Could not load boxes</h3>
            <p className="muted">{error}</p>
            <div>
              <button type="button" className="btn btn-primary" onClick={loadBoxes}>
                Retry
              </button>
            </div>
          </div>
        ) : filteredBoxes.length === 0 ? (
          <div className="state-panel stack">
            <h3>{boxes.length === 0 ? 'No boxes packed yet' : 'No boxes match that search'}</h3>
            <p className="muted">
              {boxes.length === 0
                ? 'Use the 3-Second Open-Box Capture form above to log your first box.'
                : 'Clear your search or filters to see all boxes in your move.'}
            </p>
          </div>
        ) : (
          <div className="grid-3">
            {filteredBoxes.map((box) => {
              const roomSpec = ROOMS.find((r) => r.id === box.room) || ROOMS[0];
              return (
                <article key={box.id} className="card stack" style={{ gap: 10 }}>
                  <div className="row-between">
                    <h3>{box.boxCode}</h3>
                    <span
                      className="badge badge-room"
                      style={{ color: roomSpec.color, background: roomSpec.bg, borderColor: roomSpec.border }}
                    >
                      {box.room}
                    </span>
                  </div>

                  {box.photoUrl && (
                    <img src={box.photoUrl} alt={`Open-box photo of ${box.boxCode}`} className="box-thumb" />
                  )}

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

                  <p className="small" style={{ margin: 0 }}>
                    {box.items.length > 0 ? box.items.join(', ') : <span className="muted">No items listed</span>}
                  </p>

                  {box.storageUnit && <p className="muted small" style={{ margin: 0 }}>Storage: {box.storageUnit}</p>}
                  {box.notes && <p className="muted small" style={{ margin: 0 }}>Note: {box.notes}</p>}

                  <div className="row-between" style={{ marginTop: 'auto', paddingTop: 6 }}>
                    <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                      <span className="skip-link">Status for {box.boxCode}</span>
                      <select
                        aria-label={`Move status for ${box.boxCode}`}
                        value={box.status}
                        onChange={(e) => void handleStatusChange(box.id, e.target.value as BoxStatus).catch(() => undefined)}
                      >
                        {Object.entries(BOX_STATUS_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      aria-label={`Delete ${box.boxCode}`}
                      onClick={() => handleDeleteBox(box)}
                    >
                      Delete
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
