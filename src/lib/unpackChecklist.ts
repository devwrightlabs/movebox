/**
 * Interactive unpacking checklist by room.
 * Pure helpers over the existing box manifest. Uses each box's status, so no
 * database migration is needed.
 */

export type UnpackStatus = 'packed' | 'loaded' | 'unloaded' | 'unpacked';

export interface UnpackBoxLike {
  id: string;
  boxCode: string;
  room: string;
  items: string[];
  priorities: string[];
  status: UnpackStatus;
}

export interface UnpackRoomGroup<T extends UnpackBoxLike = UnpackBoxLike> {
  room: string;
  total: number;
  unpacked: number;
  /** Boxes delivered to the new home (unloaded) but not unpacked yet. */
  readyToUnpack: number;
  /** Boxes not yet delivered (packed or loaded). */
  notArrived: number;
  sealedNight1: number;
  percent: number;
  complete: boolean;
  boxes: T[];
  nudge: string | null;
}

export interface UnpackChecklist<T extends UnpackBoxLike = UnpackBoxLike> {
  rooms: UnpackRoomGroup<T>[];
  totalBoxes: number;
  unpackedBoxes: number;
  /** Night 1 boxes that are in the new home but still sealed, across all rooms. */
  openFirstQueue: T[];
  /** Night 1 boxes that have not arrived yet. */
  openFirstNotArrived: T[];
  nextRoom: string | null;
  summary: string;
}

const STATUS_RANK: Record<UnpackStatus, number> = { unloaded: 0, packed: 1, loaded: 1, unpacked: 2 };

function isNight1(box: UnpackBoxLike): boolean {
  return box.priorities.includes('night1');
}

function sortBoxes<T extends UnpackBoxLike>(boxes: T[]): T[] {
  return boxes.slice().sort((a, b) => {
    const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rank !== 0) return rank;
    const night = (isNight1(a) ? 0 : 1) - (isNight1(b) ? 0 : 1);
    if (night !== 0) return night;
    return a.boxCode.localeCompare(b.boxCode);
  });
}

function roomNudge(group: Omit<UnpackRoomGroup, 'nudge' | 'boxes'>): string | null {
  if (group.complete) return null;
  if (group.sealedNight1 > 0 && group.percent >= 50) {
    return (
      group.room +
      ' is ' +
      group.percent +
      '% unpacked, but ' +
      group.sealedNight1 +
      ' Night 1 box' +
      (group.sealedNight1 === 1 ? ' is' : 'es are') +
      ' still sealed.'
    );
  }
  if (group.sealedNight1 > 0) {
    return (
      'Start ' +
      group.room +
      ' with ' +
      group.sealedNight1 +
      ' Night 1 box' +
      (group.sealedNight1 === 1 ? '' : 'es') +
      '.'
    );
  }
  return null;
}

/**
 * Group boxes by room for the unpacking checklist.
 * Room order: rooms with sealed Night 1 boxes first, then rooms that still have
 * boxes to unpack, then finished rooms. Within a room, boxes ready to unpack
 * come first, Night 1 before the rest, and unpacked boxes last.
 */
export function buildUnpackChecklist<T extends UnpackBoxLike>(boxes: T[]): UnpackChecklist<T> {
  const byRoom = new Map<string, T[]>();
  for (const box of boxes) {
    const list = byRoom.get(box.room) || [];
    list.push(box);
    byRoom.set(box.room, list);
  }
  const rooms: UnpackRoomGroup<T>[] = [];
  for (const [room, list] of byRoom) {
    const total = list.length;
    const unpacked = list.filter((b) => b.status === 'unpacked').length;
    const readyToUnpack = list.filter((b) => b.status === 'unloaded').length;
    const notArrived = list.filter((b) => b.status === 'packed' || b.status === 'loaded').length;
    const sealedNight1 = list.filter((b) => isNight1(b) && b.status !== 'unpacked').length;
    const percent = Math.round((unpacked / Math.max(1, total)) * 100);
    const base = { room, total, unpacked, readyToUnpack, notArrived, sealedNight1, percent, complete: unpacked === total };
    rooms.push({ ...base, boxes: sortBoxes(list), nudge: roomNudge(base) });
  }
  rooms.sort((a, b) => {
    if (a.complete !== b.complete) return a.complete ? 1 : -1;
    const aNight = a.sealedNight1 > 0 ? 0 : 1;
    const bNight = b.sealedNight1 > 0 ? 0 : 1;
    if (aNight !== bNight) return aNight - bNight;
    const aReady = a.readyToUnpack > 0 ? 0 : 1;
    const bReady = b.readyToUnpack > 0 ? 0 : 1;
    if (aReady !== bReady) return aReady - bReady;
    return a.room.localeCompare(b.room);
  });

  const openFirstQueue = sortBoxes(boxes.filter((b) => isNight1(b) && b.status === 'unloaded'));
  const openFirstNotArrived = sortBoxes(
    boxes.filter((b) => isNight1(b) && (b.status === 'packed' || b.status === 'loaded'))
  );
  const totalBoxes = boxes.length;
  const unpackedBoxes = boxes.filter((b) => b.status === 'unpacked').length;
  const next = rooms.find((r) => !r.complete) || null;

  let summary: string;
  if (totalBoxes === 0) {
    summary = 'No boxes yet. Add boxes and each room will get its own unpacking checklist.';
  } else if (unpackedBoxes === totalBoxes) {
    summary = 'Every box is unpacked. Nice work.';
  } else if (openFirstQueue.length > 0) {
    summary =
      openFirstQueue.length +
      ' Night 1 box' +
      (openFirstQueue.length === 1 ? ' is' : 'es are') +
      ' in the new home and still sealed. Unpack ' +
      (openFirstQueue.length === 1 ? 'it' : 'them') +
      ' first.';
  } else if (next) {
    summary =
      unpackedBoxes +
      ' of ' +
      totalBoxes +
      ' boxes unpacked. Next room: ' +
      next.room +
      ' (' +
      (next.total - next.unpacked) +
      ' left).';
  } else {
    summary = unpackedBoxes + ' of ' + totalBoxes + ' boxes unpacked.';
  }

  return {
    rooms,
    totalBoxes,
    unpackedBoxes,
    openFirstQueue,
    openFirstNotArrived,
    nextRoom: next ? next.room : null,
    summary,
  };
}

/**
 * Undo memory for the unpacking checklist.
 * When a box is marked unpacked, remember the status it had before, so Undo can
 * put it back to packed, loaded, or unloaded instead of always choosing unloaded.
 * Also remember the box's updatedAt right after it was marked unpacked, so the
 * banner Undo can skip a box that changed afterwards. Kept on this device only.
 */

export interface UnpackUndoRecord {
  previous: UnpackStatus;
  /** updatedAt observed right after this checklist marked the box unpacked; null until observed. */
  markedUpdatedAt: string | null;
}

export type UnpackUndoMemory = Record<string, UnpackUndoRecord>;

export const UNPACK_UNDO_KEY = 'movebox-unpack-undo-memory';

/**
 * Storage key for one user's undo memory, so two accounts on the same device
 * do not see or overwrite each other's undo records. The old shared key is not
 * read, because its records cannot be attributed to one account.
 */
export function unpackUndoKey(userId: string): string {
  return UNPACK_UNDO_KEY + ':' + encodeURIComponent(userId);
}

const UNPACK_STATUSES: readonly UnpackStatus[] = ['packed', 'loaded', 'unloaded', 'unpacked'];

function isUnpackStatus(value: unknown): value is UnpackStatus {
  return typeof value === 'string' && (UNPACK_STATUSES as readonly string[]).includes(value);
}

export function parseUnpackUndoMemory(raw: string | null): UnpackUndoMemory {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: UnpackUndoMemory = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue;
      const rec = value as { previous?: unknown; markedUpdatedAt?: unknown };
      if (!isUnpackStatus(rec.previous) || rec.previous === 'unpacked') continue;
      out[id] = {
        previous: rec.previous,
        markedUpdatedAt: typeof rec.markedUpdatedAt === 'string' ? rec.markedUpdatedAt : null,
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** Record the status a box had just before it was marked unpacked. */
export function rememberUnpackPrevious(
  memory: UnpackUndoMemory,
  boxId: string,
  previous: UnpackStatus
): UnpackUndoMemory {
  if (previous === 'unpacked') return memory;
  return { ...memory, [boxId]: { previous, markedUpdatedAt: null } };
}

export function forgetUnpackUndo(memory: UnpackUndoMemory, boxId: string): UnpackUndoMemory {
  if (!(boxId in memory)) return memory;
  const next = { ...memory };
  delete next[boxId];
  return next;
}

/**
 * Fill in updatedAt for boxes that were just marked unpacked and are now shown as
 * unpacked. Returns the same object when nothing changed.
 */
export function observeMarkedUnpacked(
  memory: UnpackUndoMemory,
  boxes: ReadonlyArray<{ id: string; status: UnpackStatus; updatedAt: string }>
): UnpackUndoMemory {
  let changed = false;
  const next = { ...memory };
  for (const box of boxes) {
    const rec = next[box.id];
    if (rec && rec.markedUpdatedAt === null && box.status === 'unpacked') {
      next[box.id] = { ...rec, markedUpdatedAt: box.updatedAt };
      changed = true;
    }
  }
  return changed ? next : memory;
}

/**
 * Drop undo records for boxes that no longer exist. Returns the same object
 * when nothing was removed.
 */
export function pruneDeletedUnpackUndo(
  memory: UnpackUndoMemory,
  boxes: ReadonlyArray<{ id: string }>
): UnpackUndoMemory {
  const ids = new Set(boxes.map((box) => box.id));
  const stale = Object.keys(memory).filter((id) => !ids.has(id));
  if (stale.length === 0) return memory;
  const next = { ...memory };
  for (const id of stale) delete next[id];
  return next;
}

export type RowUndoDecision =
  | { action: 'restore'; status: UnpackStatus }
  | { action: 'skip'; reason: 'changed' };

/**
 * Decide what an unpacked box's own Undo should do. Uses the same updatedAt
 * check as the banner Undo: if the box was edited after this checklist marked
 * it unpacked (for example changed in the manifest and later marked unpacked
 * again), the remembered previous status is outdated, so Undo is skipped.
 */
export function rowUndoDecision(
  box: { id: string; status: UnpackStatus; updatedAt: string },
  memory: UnpackUndoMemory
): RowUndoDecision {
  const rec = memory[box.id];
  if (rec && rec.markedUpdatedAt !== null && rec.markedUpdatedAt !== box.updatedAt) {
    return { action: 'skip', reason: 'changed' };
  }
  return { action: 'restore', status: rec ? rec.previous : 'unloaded' };
}

/**
 * Status an unpacked box's own Undo should restore. Falls back to unloaded when
 * this device has no record of what the box was before (for example it was
 * already unpacked when the checklist loaded).
 */
export function rowUndoStatus(memory: UnpackUndoMemory, boxId: string): UnpackStatus {
  const rec = memory[boxId];
  return rec ? rec.previous : 'unloaded';
}

export type BannerUndoDecision =
  | { action: 'restore'; status: UnpackStatus }
  | { action: 'skip'; reason: 'missing' | 'changed' };

/**
 * Decide whether the banner Undo may restore the box. Skip it when the box is
 * gone, is no longer unpacked, or was edited after it was marked unpacked.
 */
export function bannerUndoDecision(
  box: { id: string; status: UnpackStatus; updatedAt: string } | undefined,
  lastChange: { id: string; previous: UnpackStatus },
  memory: UnpackUndoMemory
): BannerUndoDecision {
  if (!box) return { action: 'skip', reason: 'missing' };
  if (box.status !== 'unpacked') return { action: 'skip', reason: 'changed' };
  const rec = memory[lastChange.id];
  if (rec && rec.markedUpdatedAt !== null && rec.markedUpdatedAt !== box.updatedAt) {
    return { action: 'skip', reason: 'changed' };
  }
  const previous = rec ? rec.previous : lastChange.previous;
  return { action: 'restore', status: previous === 'unpacked' ? 'unloaded' : previous };
}
