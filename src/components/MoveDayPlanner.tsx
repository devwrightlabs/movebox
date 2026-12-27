import { useEffect, useMemo, useState } from 'react';
import type { BoxRecord } from '../../shared/types';
import {
  buildLoadOrder,
  findCrushRisks,
  formatLoadOrderText,
  formatMissingSweepText,
  moveRoom,
  moveScopeId,
  nextBoxToLoad,
  normalizeRoomOrder,
  type DateChangeCarryOffer,
  acceptDateChangeCarry,
  declineDateChangeCarry,
  readMoveRoomOrder,
  sweepMissingBoxes,
  topLayerPlan,
  writeRoomOrder,
  readReplaceUndo,
  undoDateChangeReplace,
  dismissReplaceUndo,
  type ReplaceUndo,
} from '../lib/moveDayPlan';

export function MoveDayPlanner({
  boxes,
  userId,
  moveDate,
  onNotify,
  onMarkLoaded,
  offline = false,
}: {
  boxes: BoxRecord[];
  userId: string;
  moveDate: string | null;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
  onMarkLoaded?: (boxId: string) => Promise<void> | void;
  offline?: boolean;
}) {
  const [roomOrder, setRoomOrder] = useState<string[]>([]);
  const [copied, setCopied] = useState('');
  const [carried, setCarried] = useState(false);
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState('');
  const [dateOffer, setDateOffer] = useState<DateChangeCarryOffer | null>(null);
  const [carryNote, setCarryNote] = useState('');
  const [targetChanged, setTargetChanged] = useState(false);
  const [sourceChanged, setSourceChanged] = useState(false);
  const [sourceMissing, setSourceMissing] = useState(false);
  const [undo, setUndo] = useState<ReplaceUndo | null>(null);
  const [undoNote, setUndoNote] = useState('');

  useEffect(() => {
    let saved: string[] | null = null;
    let didCarry = false;
    let offer: DateChangeCarryOffer | null = null;
    try {
      const result = readMoveRoomOrder(localStorage, userId, moveDate);
      saved = result.order;
      didCarry = result.carriedFromUndated;
      offer = result.dateChangeOffer;
    } catch {
      saved = null;
    }
    setCarried(didCarry);
    setDateOffer(offer);
    setCarryNote('');
    setTargetChanged(false);
    setSourceChanged(false);
    setSourceMissing(false);
    setUndoNote('');
    try {
      setUndo(readReplaceUndo(localStorage, userId, moveScopeId({ id: userId, moveDate })));
    } catch {
      setUndo(null);
    }
    setRoomOrder(normalizeRoomOrder(saved, boxes));
  }, [boxes, userId, moveDate]);

  const steps = useMemo(() => buildLoadOrder(boxes, roomOrder), [boxes, roomOrder]);
  const sweep = useMemo(() => sweepMissingBoxes(boxes), [boxes]);
  const crushRisks = useMemo(() => findCrushRisks(steps), [steps]);
  const topLayer = useMemo(() => topLayerPlan(steps), [steps]);
  const loading = useMemo(() => nextBoxToLoad(boxes, steps), [boxes, steps]);

  async function markNextLoaded() {
    if (!loading.next || !loading.next.boxId || !onMarkLoaded) return;
    setMarking(true);
    setMarkError('');
    try {
      await onMarkLoaded(loading.next.boxId);
    } catch (err) {
      setMarkError(err instanceof Error ? err.message : 'Could not mark that box loaded. Try again.');
    } finally {
      setMarking(false);
    }
  }

  function answerDateOffer(carry: boolean) {
    if (!dateOffer) return;
    try {
      if (carry) {
        const result = acceptDateChangeCarry(localStorage, userId, dateOffer);
        if (result.status === 'source-missing') {
          setDateOffer(result.offer);
          setSourceMissing(true);
          setSourceChanged(false);
          setTargetChanged(false);
          setCarryNote('');
          return;
        }
        if (result.status === 'source-changed') {
          setDateOffer(result.offer);
          setSourceChanged(true);
          setSourceMissing(false);
          setTargetChanged(false);
          setCarryNote('');
          return;
        }
        if (result.status === 'target-changed') {
          setDateOffer(result.offer);
          setTargetChanged(true);
          setSourceChanged(false);
          setSourceMissing(false);
          setCarryNote('');
          if (result.offer.targetOrderAtOffer) {
            setRoomOrder(normalizeRoomOrder(result.offer.targetOrderAtOffer, boxes));
          }
          return;
        }
        setTargetChanged(false);
        setSourceChanged(false);
        setSourceMissing(false);
        setUndoNote('');
        setUndo(result.undo);
        setRoomOrder(normalizeRoomOrder(result.order, boxes));
        const from = dateOffer.fromDate
          ? 'Your unload order from ' + dateOffer.fromDate
          : 'Your unload order saved before a move date was set';
        setCarryNote(
          result.undo
            ? from + ' was carried over and replaced the order saved for this move date.'
            : from + ' was carried over.'
        );
      } else {
        declineDateChangeCarry(localStorage, userId, dateOffer);
        setCarryNote(
          dateOffer.targetHasOrder
            ? 'Kept the unload order already saved for this move date.'
            : 'Kept this move date\'s current unload order.'
        );
      }
      setDateOffer(null);
      setTargetChanged(false);
      setSourceChanged(false);
      setSourceMissing(false);
    } catch {
      onNotify('Could not save that choice on this device.', 'error');
    }
  }

  function undoReplacement() {
    if (!undo) return;
    try {
      const result = undoDateChangeReplace(localStorage, userId, moveScopeId({ id: userId, moveDate }));
      setUndo(null);
      if (result.status === 'restored') {
        setRoomOrder(normalizeRoomOrder(result.order, boxes));
        setCarryNote('');
        setUndoNote('Restored the unload order this move date had before the carry-over.');
      } else if (result.status === 'changed-since') {
        if (result.current) setRoomOrder(normalizeRoomOrder(result.current, boxes));
        setCarryNote('');
        setUndoNote('The unload order changed after the carry-over, so it was not undone. The order saved now is shown.');
      } else {
        setUndoNote('There is nothing left to undo.');
      }
    } catch {
      onNotify('Could not undo that replacement on this device.', 'error');
    }
  }

  function saveOrder(next: string[]) {
    setRoomOrder(next);
    if (undo) {
      try {
        dismissReplaceUndo(localStorage, userId, moveScopeId({ id: userId, moveDate }));
      } catch {
        /* ignore */
      }
      setUndo(null);
      setUndoNote('');
    }
    if (dateOffer) {
      // Reordering by hand is a choice to use this date's own order.
      try {
        declineDateChangeCarry(localStorage, userId, dateOffer);
      } catch {
        /* ignore */
      }
      setDateOffer(null);
    }
    try {
      writeRoomOrder(localStorage, userId, moveScopeId({ id: userId, moveDate }), next);
    } catch {
      onNotify('Could not save the room order on this device.', 'error');
    }
  }

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      onNotify(label + ' copied for the crew.', 'success');
    } catch {
      onNotify('Copy failed. Select the list and copy it manually.', 'error');
    }
  }

  return (
    <section className="card stack" aria-labelledby="move-day-heading" data-testid="move-day-planner">
      <div>
        <p className="muted small">Moving day</p>
        <h2 id="move-day-heading">Truck Load Order &amp; Missing-Box Sweep</h2>
        <p className="muted small">
          Boxes come off the truck in reverse order. If Night 1 boxes are loaded first, they end up buried and you
          spend the first night digging. Plan the load, then sweep for boxes that never arrived.
        </p>
      </div>

      {boxes.length === 0 ? (
        <div className="alert alert-info" role="status">
          <span>No boxes yet. Capture a few boxes and the load order will appear here.</span>
        </div>
      ) : (
        <>
          <div>
            <h3>Unload rooms first → last</h3>
            <p className="muted small">Rooms with a Night 1 box start at the top. Reorder for your new home.</p>
            {dateOffer && (
              <div className="alert alert-info stack" role="status" data-testid="date-change-carry-offer">
                <span>
                  {dateOffer.fromDate
                    ? 'Your move date changed. Carry over the unload order you saved for ' + dateOffer.fromDate
                    : 'Your move date changed. Carry over the unload order you saved before a date was set'}
                  {dateOffer.toDate ? ' onto ' + dateOffer.toDate + '?' : ' onto the move with no date set?'}
                  {dateOffer.targetHasOrder
                    ? ' This move date already has its own saved order. Carrying over replaces it.'
                    : ''}
                  {targetChanged
                    ? ' The order saved for this move date changed since this offer appeared.'
                    : ''}
                  {sourceChanged
                    ? ' The order saved for ' +
                      (dateOffer.fromDate ? dateOffer.fromDate : 'before a move date was set') +
                      ' changed since this offer appeared. It is now: ' +
                      dateOffer.order.join(', ') +
                      '. Nothing was carried yet.'
                    : ''}
                  {sourceMissing
                    ? ' The order saved for ' +
                      (dateOffer.fromDate ? dateOffer.fromDate : 'before a move date was set') +
                      ' is no longer on this device, so there is nothing to carry over.'
                    : ''}
                </span>
                <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ minHeight: 44 }}
                    onClick={() => answerDateOffer(true)}
                    disabled={sourceMissing}
                  >
                    {sourceChanged
                      ? 'Carry over the updated order'
                      : dateOffer.targetHasOrder
                        ? 'Replace with previous order'
                        : 'Carry over previous order'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    style={{ minHeight: 44 }}
                    onClick={() => answerDateOffer(false)}
                  >
                    {dateOffer.targetHasOrder ? 'Keep this date\'s order' : 'Keep current order'}
                  </button>
                </span>
              </div>
            )}
            {undo && !dateOffer && (
              <div className="alert alert-info stack" role="status" data-testid="replace-undo">
                <span>
                  The order this move date had before the carry-over was {undo.replacedOrder.join(', ')}.
                </span>
                <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    style={{ minHeight: 44, minWidth: 44 }}
                    onClick={undoReplacement}
                  >
                    Undo replacement
                  </button>
                </span>
              </div>
            )}
            {undoNote && (
              <p className="muted small" role="status" data-testid="replace-undo-note">
                {undoNote}
              </p>
            )}
            {carryNote && (
              <p className="muted small" role="status" data-testid="date-change-carry-note">
                {carryNote}
              </p>
            )}
            {carried && (
              <p className="muted small" role="status" data-testid="order-carried">
                Your saved unload order was kept when you set your move date.
              </p>
            )}
            <ol className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {roomOrder.map((room, index) => (
                <li key={room} className="row-between" style={{ gap: 8 }}>
                  <span>
                    {index + 1}. {room}
                  </span>
                  <span className="row">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      style={{ minWidth: 44, minHeight: 44 }}
                      aria-label={'Move ' + room + ' earlier'}
                      disabled={index === 0}
                      onClick={() => saveOrder(moveRoom(roomOrder, room, -1))}
                    >
                      Up
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      style={{ minWidth: 44, minHeight: 44 }}
                      aria-label={'Move ' + room + ' later'}
                      disabled={index === roomOrder.length - 1}
                      onClick={() => saveOrder(moveRoom(roomOrder, room, 1))}
                    >
                      Down
                    </button>
                  </span>
                </li>
              ))}
            </ol>
          </div>

          <div data-testid="next-box-to-load">
            <h3>Next box onto the truck</h3>
            <p className="muted small">
              Crews lose their place in the load list halfway through. This shows the next planned box that is still
              packed, based on each box&apos;s status.
            </p>
            <div className={loading.next ? 'alert alert-info' : 'alert alert-info'} role="status">
              <span>{loading.summary}</span>
            </div>
            {loading.totalCount > 0 && (
              <p className="muted small">
                {loading.loadedCount} of {loading.totalCount} boxes loaded · {loading.remaining} still to load
              </p>
            )}
            {loading.next && (
              <>
                <p className="muted small">{loading.next.reason}</p>
                {onMarkLoaded && loading.next.boxId && !offline ? (
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ minHeight: 44 }}
                    disabled={marking}
                    onClick={() => void markNextLoaded()}
                  >
                    {marking ? 'Marking loaded…' : 'Mark ' + loading.next.boxCode + ' loaded'}
                  </button>
                ) : (
                  <p className="muted small" role="status">
                    {offline
                      ? 'You are offline. Mark boxes loaded from the manifest once you reconnect.'
                      : 'Mark this box loaded in your manifest when it goes on the truck.'}
                  </p>
                )}
              </>
            )}
            {markError && (
              <p className="alert alert-warn" role="alert" data-testid="mark-loaded-error">
                {markError}
              </p>
            )}
          </div>

          <div>
            <h3>Load the truck in this order</h3>
            <p className="muted small">First on the list goes deepest. Last loaded is first off.</p>
            <ol className="stack">
              {steps.map((step) => (
                <li key={step.boxCode}>
                  <strong>{step.boxCode}</strong> · {step.room}
                  <div className="muted small">{step.reason}</div>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void copy(formatLoadOrderText(steps, roomOrder), 'Load order')}
            >
              Copy load order for the crew
            </button>
          </div>

          <div data-testid="crush-risk-check">
            <h3>Top layer &amp; crush-risk check (planned order only)</h3>
            <p className="muted small">
              Fragile boxes break when something heavy rides on them. This plan loads them last so they stay on top,
              then checks the planned order for any fragile box that would still end up under a heavy one.
            </p>
            <p className="muted small" data-testid="crush-planned-only">
              Planned order only: this checks the plan above, not how the truck was actually loaded. If the crew loads
              differently, check the fragile boxes on the truck yourself.
            </p>
            <div className="alert alert-info" role="status">
              <span>{topLayer.summary}</span>
            </div>
            {crushRisks.length === 0 ? (
              <p className="muted small" role="status">No crush risk in this planned load order.</p>
            ) : (
              <ul className="stack">
                {crushRisks.map((risk) => (
                  <li key={risk.fragileCode + risk.heavyCode} className="alert alert-warn" role="status">
                    {risk.message}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      <div>
        <h3>Missing-box sweep</h3>
        <div className={sweep.missingCount > 0 ? 'alert alert-warn' : 'alert alert-info'} role="status">
          <span>{sweep.summary}</span>
        </div>
        {sweep.stillOnTruck.length > 0 && (
          <p>
            <strong>Still on the truck:</strong>{' '}
            {sweep.stillOnTruck.map((b) => b.boxCode + ' (' + b.room + ')').join(', ')}
          </p>
        )}
        {sweep.notLoaded.length > 0 && (
          <p>
            <strong>Not loaded yet:</strong>{' '}
            {sweep.notLoaded.map((b) => b.boxCode + ' (' + b.room + ')').join(', ')}
          </p>
        )}
        {boxes.length > 0 && (
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => void copy(formatMissingSweepText(sweep), 'Missing-box sweep')}
          >
            Copy missing-box sweep
          </button>
        )}
        {copied && (
          <p className="muted small" role="status">
            {copied} copied.
          </p>
        )}
      </div>
    </section>
  );
}
