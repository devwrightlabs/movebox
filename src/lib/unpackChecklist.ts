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
