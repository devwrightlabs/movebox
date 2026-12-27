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

/**
 * The truck is last-in, first-out. Boxes you need first at the new home
 * (Night 1, then the first unload rooms) must be loaded last, nearest the door.
 * Heavy boxes go in earlier so they sit on the floor of the truck.
 */
export function buildLoadOrder(boxes: MoveBoxLike[], unloadRooms: string[]): LoadStep[] {
  const rank = new Map(unloadRooms.map((room, i) => [room, i]));
  const unloadSequence = boxes.slice().sort((a, b) => {
    const aNight = a.priorities.includes('night1') ? 0 : 1;
    const bNight = b.priorities.includes('night1') ? 0 : 1;
    if (aNight !== bNight) return aNight - bNight;
    const aRoom = rank.get(a.room) ?? 999;
    const bRoom = rank.get(b.room) ?? 999;
    if (aRoom !== bRoom) return aRoom - bRoom;
    // Within a room, unload fragile after sturdier boxes so they are not crushed,
    // which means fragile is loaded earlier... keep stable by code for the unload list,
    // then reverse for loading. Heavy first off is not desired; heavy last off.
    const aHeavy = a.isHeavy ? 1 : 0;
    const bHeavy = b.isHeavy ? 1 : 0;
    if (aHeavy !== bHeavy) return aHeavy - bHeavy;
    return a.boxCode.localeCompare(b.boxCode);
  });

  const loadSequence = unloadSequence.slice().reverse();
  return loadSequence.map((box, i) => {
    const reasons: string[] = [];
    if (box.priorities.includes('night1')) reasons.push('Night 1 — keep near the truck door');
    if (box.isHeavy) reasons.push('Heavy — load early, low in the truck');
    if (box.priorities.includes('fragile')) reasons.push('Fragile');
    if (box.priorities.includes('storage')) reasons.push('Storage');
    if (reasons.length === 0) reasons.push(box.room);
    return {
      loadOrder: i + 1,
      boxCode: box.boxCode,
      room: box.room,
      reason: reasons.join(' · '),
      heavy: box.isHeavy,
      fragile: box.priorities.includes('fragile'),
    };
  });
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
