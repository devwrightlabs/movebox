import { useEffect, useMemo, useState } from 'react';
import type { BoxRecord } from '../../shared/types';
import {
  buildLoadOrder,
  findCrushRisks,
  formatLoadOrderText,
  formatMissingSweepText,
  moveRoom,
  moveScopeId,
  normalizeRoomOrder,
  readRoomOrder,
  sweepMissingBoxes,
  topLayerPlan,
  writeRoomOrder,
} from '../lib/moveDayPlan';

export function MoveDayPlanner({
  boxes,
  userId,
  moveDate,
  onNotify,
}: {
  boxes: BoxRecord[];
  userId: string;
  moveDate: string | null;
  onNotify: (text: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [roomOrder, setRoomOrder] = useState<string[]>([]);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    let saved: string[] | null = null;
    try {
      saved = readRoomOrder(localStorage, userId, moveScopeId({ id: userId, moveDate }));
    } catch {
      saved = null;
    }
    setRoomOrder(normalizeRoomOrder(saved, boxes));
  }, [boxes, userId, moveDate]);

  const steps = useMemo(() => buildLoadOrder(boxes, roomOrder), [boxes, roomOrder]);
  const sweep = useMemo(() => sweepMissingBoxes(boxes), [boxes]);
  const crushRisks = useMemo(() => findCrushRisks(steps), [steps]);
  const topLayer = useMemo(() => topLayerPlan(steps), [steps]);

  function saveOrder(next: string[]) {
    setRoomOrder(next);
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
            <h3>Top layer &amp; crush-risk check</h3>
            <p className="muted small">
              Fragile boxes break when something heavy rides on them. This plan loads them last so they stay on top,
              then checks the order for any fragile box that would still end up under a heavy one.
            </p>
            <div className="alert alert-info" role="status">
              <span>{topLayer.summary}</span>
            </div>
            {crushRisks.length === 0 ? (
              <p className="muted small" role="status">No crush risk in this load order.</p>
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
