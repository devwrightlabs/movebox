import { useEffect, useMemo, useRef, useState } from 'react';
import type { BoxRecord, BoxStatus } from '../../shared/types';
import {
  bannerUndoDecision,
  buildUnpackChecklist,
  forgetUnpackUndo,
  observeMarkedUnpacked,
  parseUnpackUndoMemory,
  pruneDeletedUnpackUndo,
  UNPACK_UNDO_KEY,
  rememberUnpackPrevious,
  rowUndoDecision,
  unpackUndoKey,
  type UnpackUndoMemory,
} from '../lib/unpackChecklist';

function readUndoMemory(userId: string): UnpackUndoMemory {
  try {
    return parseUnpackUndoMemory(window.localStorage.getItem(unpackUndoKey(userId)));
  } catch {
    return {};
  }
}

function writeUndoMemory(userId: string, memory: UnpackUndoMemory) {
  try {
    window.localStorage.setItem(unpackUndoKey(userId), JSON.stringify(memory));
  } catch {
    // Storage can be full or blocked; the in-memory copy still works for this visit.
  }
}

/**
 * Interactive unpacking checklist by room.
 * Problem: once the truck is unloaded, boxes pile up and the Night 1 essentials
 * stay sealed while people unpack whatever is on top. This lists each room's
 * boxes, puts Night 1 boxes first, and lets you tick a box unpacked in one tap.
 */
export function UnpackChecklist({
  userId,
  boxes,
  loading,
  error,
  fromCache = false,
  offline,
  onRetry,
  onSetStatus,
}: {
  /** Signed-in user; undo records are stored separately for each user. */
  userId: string;
  boxes: BoxRecord[];
  loading: boolean;
  error: string | null;
  /** True when the box list came from the offline cache, which may be incomplete. */
  fromCache?: boolean;
  offline: boolean;
  onRetry: () => void;
  onSetStatus: (boxId: string, status: BoxStatus) => Promise<void>;
}) {
  const checklist = useMemo(() => buildUnpackChecklist(boxes), [boxes]);
  const [roomFilter, setRoomFilter] = useState<string>('all');
  const [hideUnpacked, setHideUnpacked] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [lastChange, setLastChange] = useState<{ id: string; boxCode: string; previous: BoxStatus } | null>(null);
  const [doneNote, setDoneNote] = useState('');
  const [undoMemory, setUndoMemory] = useState<UnpackUndoMemory>(() =>
    typeof window === 'undefined' ? {} : readUndoMemory(userId)
  );
  // Last memory this component wrote or read, used only when storage is blocked.
  const memoryRef = useRef<UnpackUndoMemory>(undoMemory);
  const loadedUserRef = useRef(userId);

  /**
   * Apply a change to the latest stored memory rather than this render's copy,
   * so quickly marking two boxes (before a re-render) keeps both records.
   */
  function updateUndoMemory(mutate: (latest: UnpackUndoMemory) => UnpackUndoMemory) {
    let latest = memoryRef.current;
    try {
      const raw = window.localStorage.getItem(unpackUndoKey(userId));
      if (raw !== null) latest = parseUnpackUndoMemory(raw);
    } catch {
      // Storage blocked; fall back to the last in-memory copy.
    }
    const next = mutate(latest);
    memoryRef.current = next;
    if (next !== latest) writeUndoMemory(userId, next);
    setUndoMemory(next);
  }

  // The old shared undo key cannot be attributed to one account; delete it.
  useEffect(() => {
    try {
      window.localStorage.removeItem(UNPACK_UNDO_KEY);
    } catch {
      // Storage blocked; nothing to delete.
    }
  }, []);

  // When a different user is shown, load that user's own undo records.
  useEffect(() => {
    if (loadedUserRef.current === userId) return;
    loadedUserRef.current = userId;
    const own = typeof window === 'undefined' ? {} : readUndoMemory(userId);
    memoryRef.current = own;
    setUndoMemory(own);
    setLastChange(null);
  }, [userId]);

  // Once a box we marked unpacked shows up as unpacked, note its updatedAt so a
  // later edit to that box can be detected before Undo runs. Also drop records
  // for boxes that were deleted, once the box list has loaded successfully.
  useEffect(() => {
    updateUndoMemory((latest) => {
      const observed = observeMarkedUnpacked(latest, boxes);
      // A cached list may be stale or partial, so never prune from it.
      return loading || error || fromCache ? observed : pruneDeletedUnpackUndo(observed, boxes);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes, loading, error, fromCache, userId]);

  async function change(box: BoxRecord, status: BoxStatus, remember: boolean) {
    setBusyId(box.id);
    setRowErrors((cur) => {
      const next = { ...cur };
      delete next[box.id];
      return next;
    });
    try {
      await onSetStatus(box.id, status);
      if (remember) {
        setLastChange({ id: box.id, boxCode: box.boxCode, previous: box.status });
        updateUndoMemory((latest) => rememberUnpackPrevious(latest, box.id, box.status));
      } else {
        setLastChange(null);
        updateUndoMemory((latest) => forgetUnpackUndo(latest, box.id));
      }
      setDoneNote(status === 'unpacked' ? box.boxCode + ' marked unpacked.' : box.boxCode + ' marked not unpacked.');
    } catch (err) {
      setRowErrors((cur) => ({
        ...cur,
        [box.id]: err instanceof Error ? err.message : 'Could not update that box. Try again.',
      }));
    } finally {
      setBusyId(null);
    }
  }

  const visibleRooms = checklist.rooms
    .filter((group) => roomFilter === 'all' || group.room === roomFilter)
    .map((group) => ({
      ...group,
      shown: hideUnpacked ? group.boxes.filter((b) => b.status !== 'unpacked') : group.boxes,
    }));

  const overallPct = Math.round((checklist.unpackedBoxes / Math.max(1, checklist.totalBoxes)) * 100);

  return (
    <section className="card stack" aria-labelledby="unpack-heading" data-testid="unpack-checklist">
      <div>
        <p className="muted small">After the truck is unloaded</p>
        <h2 id="unpack-heading">Unpacking Checklist by Room</h2>
        <p className="muted small">
          Boxes pile up in the new home and the Night 1 essentials stay sealed while you unpack whatever is on top.
          Work room by room, open Night 1 boxes first, and tick each box off as you unpack it.
        </p>
      </div>

      {loading ? (
        <div className="stack" aria-busy="true" data-testid="unpack-loading">
          <div className="skeleton" style={{ height: 20, width: '60%' }} />
          <div className="skeleton" style={{ height: 64, width: '100%' }} />
          <div className="skeleton" style={{ height: 64, width: '100%' }} />
          <span className="muted small">Loading your unpacking checklist…</span>
        </div>
      ) : error ? (
        <div className="state-panel stack" role="alert" data-testid="unpack-error">
          <h3>Could not load your unpacking checklist</h3>
          <p className="muted">{error}</p>
          <div>
            <button type="button" className="btn btn-primary" style={{ minHeight: 44 }} onClick={onRetry}>
              Retry
            </button>
          </div>
        </div>
      ) : boxes.length === 0 ? (
        <div className="alert alert-info" role="status" data-testid="unpack-empty">
          <span>{checklist.summary} Use the open-box capture form above to add your first box.</span>
        </div>
      ) : (
        <>
          {offline && (
            <div className="alert alert-warn" role="status">
              <span>You are offline. Ticking a box needs a connection, so changes may fail until you reconnect.</span>
            </div>
          )}

          <div className="alert alert-info" role="status" data-testid="unpack-summary">
            <span>{checklist.summary}</span>
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-valuenow={overallPct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Unpacking progress for the whole move"
          >
            <div className="progress-fill" style={{ width: overallPct + '%' }} />
          </div>
          <p className="muted small">
            {checklist.unpackedBoxes} of {checklist.totalBoxes} boxes unpacked ({overallPct}%)
          </p>

          {checklist.openFirstQueue.length > 0 && (
            <div className="stack" data-testid="unpack-open-first">
              <h3>Open First: Night 1 boxes still sealed</h3>
              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {checklist.openFirstQueue.map((box) => (
                  <li key={box.id} className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <span>
                      <strong>{box.boxCode}</strong> · {box.room}
                      {box.items.length > 0 ? ' · ' + box.items.slice(0, 3).join(', ') : ''}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ minHeight: 44, minWidth: 44 }}
                      disabled={busyId === box.id}
                      aria-label={'Mark Night 1 box ' + box.boxCode + ' unpacked'}
                      onClick={() => void change(box, 'unpacked', true)}
                    >
                      {busyId === box.id ? 'Saving…' : 'Unpacked'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {checklist.openFirstNotArrived.length > 0 && (
            <p className="muted small" role="status">
              Night 1 boxes not in the new home yet:{' '}
              {checklist.openFirstNotArrived.map((b) => b.boxCode + ' (' + b.room + ')').join(', ')}. Sweep for them
              before unpacking the rest.
            </p>
          )}

          {doneNote && (
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} role="status" data-testid="unpack-done-note">
              <span className="small">{doneNote}</span>
              {lastChange && (
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  style={{ minHeight: 44, minWidth: 44 }}
                  disabled={busyId === lastChange.id}
                  onClick={() => {
                    const box = boxes.find((b) => b.id === lastChange.id);
                    const decision = bannerUndoDecision(box, lastChange, undoMemory);
                    if (decision.action === 'skip' || !box) {
                      setLastChange(null);
                      setDoneNote(
                        decision.action === 'skip' && decision.reason === 'missing'
                          ? lastChange.boxCode + ' is no longer in your boxes, so Undo was skipped.'
                          : lastChange.boxCode + ' changed after it was marked unpacked, so Undo was skipped.'
                      );
                      return;
                    }
                    void change(box, decision.status, false);
                  }}
                >
                  Undo {lastChange.boxCode}
                </button>
              )}
            </div>
          )}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }} role="group" aria-label="Filter unpacking checklist by room">
            {['all', ...checklist.rooms.map((r) => r.room)].map((room) => (
              <button
                key={room}
                type="button"
                className={roomFilter === room ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                style={{ minHeight: 44, minWidth: 44 }}
                aria-pressed={roomFilter === room}
                onClick={() => setRoomFilter(room)}
              >
                {room === 'all' ? 'All rooms' : room}
              </button>
            ))}
          </div>
          <div>
            <button
              type="button"
              className={hideUnpacked ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
              style={{ minHeight: 44, minWidth: 44 }}
              aria-pressed={hideUnpacked}
              onClick={() => setHideUnpacked((v) => !v)}
            >
              {hideUnpacked ? 'Show unpacked boxes' : 'Hide unpacked boxes'}
            </button>
          </div>

          {visibleRooms.map((group) => (
            <div key={group.room} className="stack" data-testid={'unpack-room-' + group.room} style={{ gap: 8 }}>
              <div className="row-between small">
                <h3 style={{ margin: 0 }}>{group.room}</h3>
                <span className="muted">
                  {group.unpacked}/{group.total} unpacked ({group.percent}%)
                </span>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuenow={group.percent}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={group.room + ' unpacking checklist progress'}
              >
                <div className="progress-fill" style={{ width: group.percent + '%' }} />
              </div>
              {group.complete ? (
                <p className="muted small" role="status">
                  {group.room} is fully unpacked.
                </p>
              ) : group.nudge ? (
                <p className="small" role="status">
                  {group.nudge}
                </p>
              ) : null}
              {group.shown.length === 0 ? (
                <p className="muted small">Every box in {group.room} is unpacked.</p>
              ) : (
                <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {group.shown.map((box) => {
                    const night1 = box.priorities.includes('night1');
                    const arrived = box.status === 'unloaded' || box.status === 'unpacked';
                    return (
                      <li key={box.id} className="stack" style={{ gap: 4 }}>
                        <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                            <strong>{box.boxCode}</strong>
                            {night1 && <span className="badge badge-warn" style={{ marginLeft: 6 }}>NIGHT 1</span>}
                            <br />
                            <span className="muted small">
                              {box.status === 'unpacked'
                                ? 'Unpacked'
                                : box.status === 'unloaded'
                                  ? 'In the room, still sealed'
                                  : box.status === 'loaded'
                                    ? 'Still on the truck'
                                    : 'Not loaded yet'}
                              {box.items.length > 0 ? ' · ' + box.items.slice(0, 3).join(', ') : ''}
                            </span>
                          </span>
                          {box.status === 'unpacked' ? (
                            <button
                              type="button"
                              className="btn btn-outline btn-sm"
                              style={{ minHeight: 44, minWidth: 44 }}
                              disabled={busyId === box.id}
                              aria-label={'Mark ' + box.boxCode + ' not unpacked'}
                              onClick={() => {
                                const decision = rowUndoDecision(box, undoMemory);
                                if (decision.action === 'skip') {
                                  setRowErrors((cur) => ({
                                    ...cur,
                                    [box.id]:
                                      box.boxCode +
                                      ' changed after it was marked unpacked, so Undo was skipped. Use the box list to set its status.',
                                  }));
                                  return;
                                }
                                void change(box, decision.status, false);
                              }}
                            >
                              {busyId === box.id ? 'Saving…' : 'Undo'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={night1 && arrived ? 'btn btn-primary btn-sm' : 'btn btn-outline btn-sm'}
                              style={{ minHeight: 44, minWidth: 44 }}
                              disabled={busyId === box.id}
                              aria-label={'Mark ' + box.boxCode + ' unpacked'}
                              onClick={() => void change(box, 'unpacked', true)}
                            >
                              {busyId === box.id ? 'Saving…' : 'Mark unpacked'}
                            </button>
                          )}
                        </div>
                        {rowErrors[box.id] && (
                          <p className="alert alert-warn small" role="alert" style={{ margin: 0 }}>
                            {rowErrors[box.id]}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ))}
        </>
      )}
    </section>
  );
}
