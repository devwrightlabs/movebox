/**
 * MoveBox moving-day helpers: truck load order and the missing-box sweep.
 * Pure functions over the existing box manifest. Room unload order is saved
 * on this device only (localStorage). No database migration, no R2.
 */

export type MoveBoxStatus = 'packed' | 'loaded' | 'unloaded' | 'unpacked';

export interface MoveBoxLike {
  boxCode: string;
  room: string;
  priorities: string[];
  isHeavy: boolean;
  status: MoveBoxStatus;
}

export interface LoadStep {
  loadOrder: number;
  boxCode: string;
  room: string;
  reason: string;
  heavy: boolean;
  fragile: boolean;
}

export interface RoomUnloadPlan {
  room: string;
  unloadRank: number;
  boxCount: number;
  night1: boolean;
}

const DEFAULT_ROOM_ORDER = [
  'Kitchen',
  'Bedroom',
  'Bathroom',
  'Living Room',
  'Kids',
  'Office',
  'Garage',
  'Storage',
];

export function defaultUnloadRooms(boxes: MoveBoxLike[]): string[] {
  const present = new Set(boxes.map((b) => b.room));
  const ordered = DEFAULT_ROOM_ORDER.filter((room) => present.has(room));
  for (const room of present) {
    if (!ordered.includes(room)) ordered.push(room);
  }
  // Rooms that contain a Night 1 box should be unloaded first.
  const night1Rooms = new Set(boxes.filter((b) => b.priorities.includes('night1')).map((b) => b.room));
  return [
    ...ordered.filter((room) => night1Rooms.has(room)),
    ...ordered.filter((room) => !night1Rooms.has(room)),
  ];
}

export function normalizeRoomOrder(saved: string[] | null, boxes: MoveBoxLike[]): string[] {
  const fallback = defaultUnloadRooms(boxes);
  if (!saved || saved.length === 0) return fallback;
  const present = new Set(fallback);
  const kept = saved.filter((room) => present.has(room));
  for (const room of fallback) {
    if (!kept.includes(room)) kept.push(room);
  }
  return kept;
}

export function moveRoom(order: string[], room: string, direction: -1 | 1): string[] {
  const index = order.indexOf(room);
  const next = index + direction;
  if (index < 0 || next < 0 || next >= order.length) return order.slice();
  const copy = order.slice();
  const [item] = copy.splice(index, 1);
  copy.splice(next, 0, item);
  return copy;
}

function isFragile(box: MoveBoxLike): boolean {
  return box.priorities.includes('fragile');
}

/**
 * The truck is last-in, first-out. Boxes you need first at the new home
 * (Night 1, then the first unload rooms) must be loaded last, nearest the door.
 * Heavy boxes go in earlier so they sit on the floor of the truck.
 * Fragile boxes are loaded last of all so they ride on top, where nothing is
 * stacked on them. Night 1 boxes stay the last non-fragile boxes loaded, so
 * they are still right by the door once the fragile top layer comes off.
 */
export function buildLoadOrder(boxes: MoveBoxLike[], unloadRooms: string[]): LoadStep[] {
  const rank = new Map(unloadRooms.map((room, i) => [room, i]));
  const unloadSequence = boxes.slice().sort((a, b) => {
    // Fragile boxes come off first (they were loaded last, on top).
    const aFragile = isFragile(a) ? 0 : 1;
    const bFragile = isFragile(b) ? 0 : 1;
    if (aFragile !== bFragile) return aFragile - bFragile;
    const aNight = a.priorities.includes('night1') ? 0 : 1;
    const bNight = b.priorities.includes('night1') ? 0 : 1;
    if (aNight !== bNight) return aNight - bNight;
    const aRoom = rank.get(a.room) ?? 999;
    const bRoom = rank.get(b.room) ?? 999;
    if (aRoom !== bRoom) return aRoom - bRoom;
    // Within a room, heavy boxes come off last, so they were loaded first and sit low.
    const aHeavy = a.isHeavy ? 1 : 0;
    const bHeavy = b.isHeavy ? 1 : 0;
    if (aHeavy !== bHeavy) return aHeavy - bHeavy;
    return a.boxCode.localeCompare(b.boxCode);
  });

  const loadSequence = unloadSequence.slice().reverse();
  const fragileCount = loadSequence.filter(isFragile).length;
  return loadSequence.map((box, i) => {
    const reasons: string[] = [];
    const fragile = isFragile(box);
    if (fragile) reasons.push('Fragile — load last, keep on top');
    if (box.priorities.includes('night1')) {
      reasons.push(fragileCount > 0 && !fragile ? 'Night 1 — keep near the truck door, under the fragile top layer' : 'Night 1 — keep near the truck door');
    }
    if (box.isHeavy && !fragile) reasons.push('Heavy — load early, low in the truck');
    if (box.isHeavy && fragile) reasons.push('Heavy but fragile — still keep on top');
    if (box.priorities.includes('storage')) reasons.push('Storage');
    if (reasons.length === 0) reasons.push(box.room);
    return {
      loadOrder: i + 1,
      boxCode: box.boxCode,
      room: box.room,
      reason: reasons.join(' · '),
      heavy: box.isHeavy,
      fragile,
    };
  });
}

export interface StackWarning {
  fragileCode: string;
  heavyCode: string;
  message: string;
}

/**
 * Standout feature: crush-risk check.
 * A fragile box is at risk when a heavy box is loaded after it, because that
 * heavy box ends up on top of it. The planned order avoids this, but the check
 * also catches a crew that loads differently from the plan.
 */
export function findCrushRisks(steps: LoadStep[]): StackWarning[] {
  const warnings: StackWarning[] = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step.fragile) continue;
    const heavyAfter = steps.slice(i + 1).find((later) => later.heavy && !later.fragile);
    if (heavyAfter) {
      warnings.push({
        fragileCode: step.boxCode,
        heavyCode: heavyAfter.boxCode,
        message:
          step.boxCode +
          ' is fragile but ' +
          heavyAfter.boxCode +
          ' is loaded after it and would sit on top. Move ' +
          step.boxCode +
          ' to the top layer.',
      });
    }
  }
  return warnings;
}

export interface TopLayerPlan {
  fragileCodes: string[];
  night1Codes: string[];
  summary: string;
}

/** What should be nearest the door: fragile boxes on top, Night 1 boxes just under them. */
export function topLayerPlan(steps: LoadStep[]): TopLayerPlan {
  const fragileCodes = steps.filter((s) => s.fragile).map((s) => s.boxCode);
  const night1Codes = steps.filter((s) => !s.fragile && /Night 1/.test(s.reason)).map((s) => s.boxCode);
  let summary: string;
  if (steps.length === 0) summary = 'No boxes to load yet.';
  else if (fragileCodes.length === 0) summary = 'No fragile boxes. Load Night 1 boxes last so they are first off.';
  else {
    summary =
      'Top layer, loaded last: ' +
      fragileCodes.join(', ') +
      '.' +
      (night1Codes.length ? ' Just under them, Night 1: ' + night1Codes.join(', ') + '.' : '');
  }
  return { fragileCodes, night1Codes, summary };
}

export function formatLoadOrderText(steps: LoadStep[], unloadRooms: string[]): string {
  const lines = [
    'MoveBox truck load order',
    'Unload rooms first → last: ' + unloadRooms.join(' → '),
    'Load in this order (first loaded goes deepest):',
  ];
  for (const step of steps) {
    lines.push(step.loadOrder + '. ' + step.boxCode + ' · ' + step.room + ' · ' + step.reason);
  }
  return lines.join('\n');
}

export interface MissingSweep {
  notLoaded: MoveBoxLike[];
  stillOnTruck: MoveBoxLike[];
  arrived: MoveBoxLike[];
  missingCount: number;
  summary: string;
}

export function sweepMissingBoxes(boxes: MoveBoxLike[]): MissingSweep {
  const notLoaded = boxes.filter((b) => b.status === 'packed');
  const stillOnTruck = boxes.filter((b) => b.status === 'loaded');
  const arrived = boxes.filter((b) => b.status === 'unloaded' || b.status === 'unpacked');
  const missingCount = notLoaded.length + stillOnTruck.length;
  let summary: string;
  if (boxes.length === 0) {
    summary = 'No boxes yet. Add boxes to your manifest before the truck leaves.';
  } else if (missingCount === 0) {
    summary = 'Every box is unloaded or unpacked. Nothing is still missing.';
  } else {
    summary =
      missingCount +
      ' box' +
      (missingCount === 1 ? '' : 'es') +
      ' not yet in the new home: ' +
      stillOnTruck.length +
      ' still on the truck, ' +
      notLoaded.length +
      ' not loaded yet.';
  }
  return { notLoaded, stillOnTruck, arrived, missingCount, summary };
}

export function formatMissingSweepText(sweep: MissingSweep): string {
  const lines = ['MoveBox missing-box sweep', sweep.summary];
  if (sweep.stillOnTruck.length) {
    lines.push('Still on the truck: ' + sweep.stillOnTruck.map((b) => b.boxCode + ' (' + b.room + ')').join(', '));
  }
  if (sweep.notLoaded.length) {
    lines.push('Not loaded yet: ' + sweep.notLoaded.map((b) => b.boxCode + ' (' + b.room + ')').join(', '));
  }
  return lines.join('\n');
}

export const LEGACY_ORDER_KEY = 'movebox-unload-room-order';
const CLAIM_KEY = 'movebox-unload-room-order:legacy-claimed-by';

export interface OrderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function cleanPart(value: string): string {
  return encodeURIComponent(String(value || '').trim() || 'unknown');
}

/** Each signed-in user and each move gets its own saved unload order. */
export function scopedOrderKey(userId: string, moveId: string): string {
  return LEGACY_ORDER_KEY + ':' + cleanPart(userId) + ':' + cleanPart(moveId);
}

/**
 * One move per account today; the move is identified by the account plus its
 * move date when set, so a later move on the same account starts fresh.
 * Renaming the move does not lose the saved order.
 */
export function moveScopeId(user: { id: string; moveDate: string | null }): string {
  const date = (user.moveDate || '').trim();
  return date ? user.id + '@' + date : user.id;
}

function parseOrder(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const rooms = parsed.filter((room): room is string => typeof room === 'string' && room.trim().length > 0).slice(0, 40);
    return rooms.length ? rooms : null;
  } catch {
    return null;
  }
}

/**
 * Read this user+move order. If none is saved yet, adopt the old shared key once,
 * copy it into the scoped key, and remove the old key so another user or move on
 * this device does not inherit it. Corrupt saved data is ignored.
 */
export function readRoomOrder(storage: OrderStorage, userId: string, moveId: string): string[] | null {
  const key = scopedOrderKey(userId, moveId);
  const scoped = parseOrder(storage.getItem(key));
  if (scoped) return scoped;
  const legacyRaw = storage.getItem(LEGACY_ORDER_KEY);
  if (legacyRaw === null) return null;
  const claimedBy = storage.getItem(CLAIM_KEY);
  if (claimedBy && claimedBy !== key) return null;
  const legacy = parseOrder(legacyRaw);
  try {
    if (legacy) storage.setItem(key, JSON.stringify(legacy));
    storage.setItem(CLAIM_KEY, key);
    storage.removeItem(LEGACY_ORDER_KEY);
  } catch {
    /* keep going with whatever we could read */
  }
  return legacy;
}

export function writeRoomOrder(storage: OrderStorage, userId: string, moveId: string, order: string[]): void {
  storage.setItem(scopedOrderKey(userId, moveId), JSON.stringify(order));
}

/**
 * Which dated move inherited this user's undated saved order. Set once, the
 * first time a move date is set, so a later move on a different date starts
 * fresh instead of inheriting the old order again.
 */
function carriedToKey(userId: string): string {
  return LEGACY_ORDER_KEY + ':' + cleanPart(userId) + ':undated-carried-to';
}

export interface MoveOrderRead {
  order: string[] | null;
  /** True when the undated order was carried into this dated move on this read. */
  carriedFromUndated: boolean;
  /** Set when the move date changed and a previous order can be carried only if the user chooses. */
  dateChangeOffer: DateChangeCarryOffer | null;
}

/**
 * Read this user's order for this move. When a move date is first set, the move
 * id changes from the user id to "user@date", so an order saved before the date
 * existed would otherwise disappear. If the dated move has no saved order yet,
 * carry this same user's undated order over once. Keys always include the user
 * id, so another user on this device never inherits it.
 */
export function readMoveRoomOrder(
  storage: OrderStorage,
  userId: string,
  moveDate: string | null
): MoveOrderRead {
  const moveId = moveScopeId({ id: userId, moveDate });
  const direct = readRoomOrder(storage, userId, moveId);
  if (moveId === userId) return withDateChangeOffer(storage, userId, moveId, { order: direct, carriedFromUndated: false });
  if (direct) {
    // Keep saying the order was carried for this dated move on later visits too.
    return withDateChangeOffer(storage, userId, moveId, { order: direct, carriedFromUndated: storage.getItem(carriedToKey(userId)) === moveId });
  }

  const undatedKey = scopedOrderKey(userId, userId);
  const undated = parseOrder(storage.getItem(undatedKey));
  if (!undated) return withDateChangeOffer(storage, userId, moveId, { order: null, carriedFromUndated: false });
  const carriedTo = storage.getItem(carriedToKey(userId));
  if (carriedTo && carriedTo !== moveId) return withDateChangeOffer(storage, userId, moveId, { order: null, carriedFromUndated: false });
  try {
    storage.setItem(scopedOrderKey(userId, moveId), JSON.stringify(undated));
    storage.setItem(carriedToKey(userId), moveId);
  } catch {
    /* still show the carried order even if it could not be saved */
  }
  return withDateChangeOffer(storage, userId, moveId, { order: undated, carriedFromUndated: true });
}


/**
 * The move scope (user id, or "user@date") this user last viewed the planner on.
 * Used to notice when the move date changes, including a change to another date
 * or clearing the date, so the previous unload order can be offered.
 */
function lastScopeKey(userId: string): string {
  return LEGACY_ORDER_KEY + ':' + cleanPart(userId) + ':last-scope';
}

function declinedCarryKey(userId: string, fromMoveId: string, toMoveId: string): string {
  return (
    LEGACY_ORDER_KEY +
    ':' +
    cleanPart(userId) +
    ':declined-carry:' +
    cleanPart(fromMoveId) +
    '>' +
    cleanPart(toMoveId)
  );
}

export interface DateChangeCarryOffer {
  fromMoveId: string;
  toMoveId: string;
  /** Move date the previous order was saved for, or null if it was saved before a date was set. */
  fromDate: string | null;
  order: string[];
  /** True when the new move date already has its own saved order, which carrying would replace. */
  targetHasOrder: boolean;
  /** Target date's saved order when this offer was shown, so a later change can be detected. */
  targetOrderAtOffer: string[] | null;
  /** Move date this offer would write into, or null if the date was cleared. */
  toDate: string | null;
}

function dateFromScope(userId: string, scope: string): string | null {
  const prefix = userId + '@';
  return scope.startsWith(prefix) ? scope.slice(prefix.length) : null;
}

function rememberScope(storage: OrderStorage, userId: string, moveId: string): void {
  try {
    storage.setItem(lastScopeKey(userId), moveId);
  } catch {
    /* remembering the scope is best effort */
  }
}

/**
 * After the normal read, see whether this user changed the move date since the
 * planner was last shown. If the previous move has a saved order that differs
 * from what the new date shows, offer to carry it. Nothing is copied until the
 * user chooses, and an order already saved for the new date is never replaced
 * without that choice. Keys include the user id, so offers stay per user.
 */
function withDateChangeOffer(
  storage: OrderStorage,
  userId: string,
  moveId: string,
  read: { order: string[] | null; carriedFromUndated: boolean }
): MoveOrderRead {
  let last: string | null = null;
  try {
    last = storage.getItem(lastScopeKey(userId));
  } catch {
    last = null;
  }
  if (!last) {
    rememberScope(storage, userId, moveId);
    return { ...read, dateChangeOffer: null };
  }
  if (last === moveId) return { ...read, dateChangeOffer: null };

  // The first time a date is set, the undated order is already carried automatically.
  const autoCarried = read.carriedFromUndated && last === userId;
  const previous = autoCarried ? null : parseOrder(storage.getItem(scopedOrderKey(userId, last)));
  const declined = storage.getItem(declinedCarryKey(userId, last, moveId)) === '1';
  const currentSaved = parseOrder(storage.getItem(scopedOrderKey(userId, moveId)));
  const same = previous && read.order && JSON.stringify(previous) === JSON.stringify(read.order);
  if (!previous || declined || same) {
    rememberScope(storage, userId, moveId);
    return { ...read, dateChangeOffer: null };
  }
  // Leave last-scope on the previous move until the user answers, so the offer survives a reload.
  return {
    ...read,
    dateChangeOffer: {
      fromMoveId: last,
      toMoveId: moveId,
      fromDate: dateFromScope(userId, last),
      order: previous,
      targetHasOrder: Boolean(currentSaved),
      targetOrderAtOffer: currentSaved,
      toDate: dateFromScope(userId, moveId),
    },
  };
}

export interface ReplaceUndo {
  toMoveId: string;
  /** Order that was saved for the target date before the carry replaced it. */
  replacedOrder: string[];
  /** Order that the carry wrote, so a later edit can be detected before undoing. */
  carriedOrder: string[];
}

export type AcceptDateChangeResult =
  | { status: 'carried'; undo: ReplaceUndo | null; order: string[] }
  | { status: 'target-changed'; offer: DateChangeCarryOffer }
  | { status: 'source-changed'; offer: DateChangeCarryOffer }
  | { status: 'source-missing'; offer: DateChangeCarryOffer };

function sameOrder(a: string[] | null, b: string[] | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function undoReplaceKey(userId: string, moveId: string): string {
  return LEGACY_ORDER_KEY + ':' + cleanPart(userId) + ':undo-replace:' + cleanPart(moveId);
}

function readUndoRecord(storage: OrderStorage, userId: string, moveId: string): ReplaceUndo | null {
  try {
    const raw = storage.getItem(undoReplaceKey(userId, moveId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ReplaceUndo>;
    const replaced = Array.isArray(parsed.replacedOrder) ? parsed.replacedOrder.filter((r) => typeof r === 'string') : [];
    const carried = Array.isArray(parsed.carriedOrder) ? parsed.carriedOrder.filter((r) => typeof r === 'string') : [];
    if (!replaced.length || !carried.length) return null;
    return { toMoveId: moveId, replacedOrder: replaced, carriedOrder: carried };
  } catch {
    return null;
  }
}

function clearUndoRecord(storage: OrderStorage, userId: string, moveId: string): void {
  try {
    storage.removeItem(undoReplaceKey(userId, moveId));
  } catch {
    /* ignore */
  }
}

/**
 * The undo for a replacement on this move, if one is still possible. It is only
 * offered while the saved order is still the one the carry wrote, so undoing
 * never throws away a later edit.
 */
export function readReplaceUndo(storage: OrderStorage, userId: string, moveId: string): ReplaceUndo | null {
  const record = readUndoRecord(storage, userId, moveId);
  if (!record) return null;
  const current = parseOrder(storage.getItem(scopedOrderKey(userId, moveId)));
  return sameOrder(current, record.carriedOrder) ? record : null;
}

export type UndoReplaceResult =
  | { status: 'restored'; order: string[] }
  | { status: 'changed-since'; current: string[] | null }
  | { status: 'nothing-to-undo' };

/** Put back the order that a carry-over replaced, unless the order changed after the carry. */
export function undoDateChangeReplace(storage: OrderStorage, userId: string, moveId: string): UndoReplaceResult {
  const record = readUndoRecord(storage, userId, moveId);
  if (!record) return { status: 'nothing-to-undo' };
  const current = parseOrder(storage.getItem(scopedOrderKey(userId, moveId)));
  if (!sameOrder(current, record.carriedOrder)) {
    clearUndoRecord(storage, userId, moveId);
    return { status: 'changed-since', current };
  }
  storage.setItem(scopedOrderKey(userId, moveId), JSON.stringify(record.replacedOrder));
  clearUndoRecord(storage, userId, moveId);
  return { status: 'restored', order: record.replacedOrder };
}

/** Drop the undo, for example once the user reorders by hand. */
export function dismissReplaceUndo(storage: OrderStorage, userId: string, moveId: string): void {
  clearUndoRecord(storage, userId, moveId);
}

/**
 * User chose to carry the previous move's unload order into the current move date.
 * Re-read the source first: if the previous move's order was edited after the
 * offer appeared, carry the latest version only after the user sees it. If it
 * was removed, do not carry anything.
 * Then re-read the target. If another tab saved a different order there after
 * the offer appeared, do not overwrite it; return the offer again with the
 * replacement warning so the user can decide.
 * When the carry replaces a different saved order, remember that order so the
 * user can undo the replacement.
 */
export function acceptDateChangeCarry(
  storage: OrderStorage,
  userId: string,
  offer: DateChangeCarryOffer
): AcceptDateChangeResult {
  const currentSource = parseOrder(storage.getItem(scopedOrderKey(userId, offer.fromMoveId)));
  const currentTarget = parseOrder(storage.getItem(scopedOrderKey(userId, offer.toMoveId)));
  if (!currentSource) {
    return {
      status: 'source-missing',
      offer: { ...offer, targetHasOrder: Boolean(currentTarget), targetOrderAtOffer: currentTarget },
    };
  }
  if (!sameOrder(currentSource, offer.order)) {
    return {
      status: 'source-changed',
      offer: {
        ...offer,
        order: currentSource,
        targetHasOrder: Boolean(currentTarget),
        targetOrderAtOffer: currentTarget,
      },
    };
  }
  const snapshot = offer.targetOrderAtOffer ?? null;
  const targetChanged = !sameOrder(currentTarget, snapshot);
  const wouldReplaceDifferentOrder = Boolean(currentTarget) && !sameOrder(currentTarget, offer.order);
  if (targetChanged && wouldReplaceDifferentOrder) {
    return {
      status: 'target-changed',
      offer: {
        ...offer,
        targetHasOrder: true,
        targetOrderAtOffer: currentTarget,
      },
    };
  }
  storage.setItem(scopedOrderKey(userId, offer.toMoveId), JSON.stringify(currentSource));
  storage.removeItem(declinedCarryKey(userId, offer.fromMoveId, offer.toMoveId));
  let undo: ReplaceUndo | null = null;
  if (currentTarget && !sameOrder(currentTarget, currentSource)) {
    undo = { toMoveId: offer.toMoveId, replacedOrder: currentTarget, carriedOrder: currentSource };
    try {
      storage.setItem(undoReplaceKey(userId, offer.toMoveId), JSON.stringify(undo));
    } catch {
      /* undo is best effort */
    }
  } else {
    clearUndoRecord(storage, userId, offer.toMoveId);
  }
  rememberScope(storage, userId, offer.toMoveId);
  return { status: 'carried', undo, order: currentSource };
}

/** User chose to keep the current move date's order. Nothing already saved is changed. */
export function declineDateChangeCarry(
  storage: OrderStorage,
  userId: string,
  offer: DateChangeCarryOffer
): void {
  try {
    storage.setItem(declinedCarryKey(userId, offer.fromMoveId, offer.toMoveId), '1');
  } catch {
    /* ignore */
  }
  rememberScope(storage, userId, offer.toMoveId);
}

export interface NextBoxToLoad {
  boxId: string | null;
  boxCode: string;
  room: string;
  loadOrder: number;
  reason: string;
  fragile: boolean;
  heavy: boolean;
}

export interface LoadingProgress {
  next: NextBoxToLoad | null;
  loadedCount: number;
  totalCount: number;
  remaining: number;
  summary: string;
}

/**
 * Standout feature: "Next box onto the truck".
 * On moving day the crew loses its place in the load list. This finds the first
 * box in the planned load order that is still packed, using the real box status,
 * and counts how many boxes are already on the truck or beyond.
 */
export function nextBoxToLoad(
  boxes: (MoveBoxLike & { id?: string })[],
  steps: LoadStep[]
): LoadingProgress {
  const byCode = new Map(boxes.map((b) => [b.boxCode, b]));
  const totalCount = steps.length;
  let loadedCount = 0;
  let next: NextBoxToLoad | null = null;
  for (const step of steps) {
    const box = byCode.get(step.boxCode);
    const status = box ? box.status : 'packed';
    if (status === 'packed') {
      if (!next) {
        next = {
          boxId: box && box.id ? box.id : null,
          boxCode: step.boxCode,
          room: step.room,
          loadOrder: step.loadOrder,
          reason: step.reason,
          fragile: step.fragile,
          heavy: step.heavy,
        };
      }
    } else {
      loadedCount += 1;
    }
  }
  const remaining = totalCount - loadedCount;
  let summary: string;
  if (totalCount === 0) summary = 'No boxes to load yet.';
  else if (!next) summary = 'Every box is on the truck or already unloaded. Next: sweep for missing boxes.';
  else summary = 'Next onto the truck: ' + next.boxCode + ' (' + next.room + '), step ' + next.loadOrder + ' of ' + totalCount + '.';
  return { next, loadedCount, totalCount, remaining, summary };
}
