import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_ORDER_KEY,
  buildLoadOrder,
  defaultUnloadRooms,
  moveScopeId,
  nextBoxToLoad,
  readMoveRoomOrder,
  readRoomOrder,
  scopedOrderKey,
  writeRoomOrder,
  type MoveBoxLike,
  type OrderStorage,
} from '../../src/lib/moveDayPlan.ts';

function memoryStorage(initial: Record<string, string> = {}): OrderStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
}

test('saved unload order carries over when a move date is first set', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', moveScopeId({ id: 'user_a', moveDate: null }), ['Bedroom', 'Kitchen', 'Garage']);
  const first = readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  assert.deepEqual(first.order, ['Bedroom', 'Kitchen', 'Garage']);
  assert.equal(first.carriedFromUndated, true);
  const again = readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  assert.deepEqual(again.order, ['Bedroom', 'Kitchen', 'Garage']);
  assert.equal(again.carriedFromUndated, true, 'notice stays on later visits to the same dated move');
});

test('carried order does not leak to another user, and a later move date starts fresh', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', 'user_a', ['Bedroom', 'Kitchen']);
  assert.equal(readMoveRoomOrder(storage, 'user_b', '2027-01-10').order, null);
  assert.equal(readMoveRoomOrder(storage, 'user_b', null).order, null);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const later = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.equal(later.order, null);
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', '2027-01-10').order, ['Bedroom', 'Kitchen']);
  // user_b's own last-scope marker is per user and holds no order; it is not a leak.
  const datedKeys = Object.keys(storage.data).filter((k) => k.includes('user_b') && !k.endsWith(':last-scope'));
  assert.deepEqual(datedKeys, []);
});

test('a dated order already saved is not overwritten by the undated order', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', 'user_a', ['Bedroom', 'Kitchen']);
  writeRoomOrder(storage, 'user_a', moveScopeId({ id: 'user_a', moveDate: '2027-01-10' }), ['Garage']);
  const read = readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  assert.deepEqual(read.order, ['Garage']);
  assert.equal(read.carriedFromUndated, false);
});

test('legacy shared order is still adopted once for the undated move', () => {
  const storage = memoryStorage({ [LEGACY_ORDER_KEY]: JSON.stringify(['Kitchen']) });
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', null).order, ['Kitchen']);
  assert.equal(readRoomOrder(storage, 'user_b', 'user_b'), null);
  assert.ok(scopedOrderKey('user_a', 'user_a'));
});

const boxes: (MoveBoxLike & { id: string })[] = [
  { id: '1', boxCode: 'BOX-001', room: 'Garage', priorities: ['storage'], isHeavy: true, status: 'packed' },
  { id: '2', boxCode: 'BOX-002', room: 'Kitchen', priorities: ['night1'], isHeavy: false, status: 'loaded' },
  { id: '3', boxCode: 'BOX-003', room: 'Bedroom', priorities: [], isHeavy: false, status: 'unloaded' },
  { id: '4', boxCode: 'BOX-004', room: 'Kitchen', priorities: ['fragile'], isHeavy: false, status: 'packed' },
];

test('next box onto the truck is the first planned box still packed', () => {
  const steps = buildLoadOrder(boxes, defaultUnloadRooms(boxes));
  const progress = nextBoxToLoad(boxes, steps);
  const firstPacked = steps.find((s) => boxes.find((b) => b.boxCode === s.boxCode)?.status === 'packed');
  assert.ok(firstPacked);
  assert.equal(progress.next?.boxCode, firstPacked!.boxCode);
  assert.equal(progress.next?.boxId, boxes.find((b) => b.boxCode === firstPacked!.boxCode)?.id);
  assert.equal(progress.loadedCount, 2);
  assert.equal(progress.remaining, 2);
  assert.match(progress.summary, /Next onto the truck/);
});

test('next box is empty when every box is loaded, and when there are no boxes', () => {
  const done = boxes.map((b) => ({ ...b, status: 'loaded' as const }));
  const steps = buildLoadOrder(done, defaultUnloadRooms(done));
  const progress = nextBoxToLoad(done, steps);
  assert.equal(progress.next, null);
  assert.match(progress.summary, /Every box is on the truck/);
  assert.equal(nextBoxToLoad([], []).summary, 'No boxes to load yet.');
});
