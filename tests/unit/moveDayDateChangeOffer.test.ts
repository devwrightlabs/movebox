import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptDateChangeCarry,
  declineDateChangeCarry,
  moveScopeId,
  readMoveRoomOrder,
  scopedOrderKey,
  writeRoomOrder,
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

const scope = (id: string, date: string | null) => moveScopeId({ id, moveDate: date });

test('changing from one move date to another offers the previous order without copying it', () => {
  const storage = memoryStorage();
  readMoveRoomOrder(storage, 'user_a', null);
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const changed = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.equal(changed.order, null, 'new date is not filled in before the user chooses');
  assert.ok(changed.dateChangeOffer);
  assert.deepEqual(changed.dateChangeOffer?.order, ['Garage', 'Kitchen']);
  assert.equal(changed.dateChangeOffer?.fromDate, '2027-01-10');
  assert.equal(changed.dateChangeOffer?.targetHasOrder, false);
  assert.equal(storage.data[scopedOrderKey('user_a', scope('user_a', '2027-06-01'))], undefined);
  const reload = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.ok(reload.dateChangeOffer, 'offer survives a reload until answered');
});

test('accepting the offer carries the order for this user only', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const offer = readMoveRoomOrder(storage, 'user_a', '2027-06-01').dateChangeOffer!;
  acceptDateChangeCarry(storage, 'user_a', offer);
  const after = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.deepEqual(after.order, ['Garage', 'Kitchen']);
  assert.equal(after.dateChangeOffer, null);
  assert.equal(readMoveRoomOrder(storage, 'user_b', '2027-06-01').order, null);
  assert.equal(readMoveRoomOrder(storage, 'user_b', '2027-06-01').dateChangeOffer, null);
  assert.deepEqual(Object.keys(storage.data).filter((k) => k.includes('user_b') && !k.endsWith(':last-scope')), []);
});

test('declining the offer leaves the new date unchanged and does not ask again', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const offer = readMoveRoomOrder(storage, 'user_a', '2027-06-01').dateChangeOffer!;
  declineDateChangeCarry(storage, 'user_a', offer);
  const after = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.equal(after.order, null);
  assert.equal(after.dateChangeOffer, null);
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', '2027-01-10').order, ['Garage', 'Kitchen']);
});

test('an order already saved for the new date is not overwritten unless the user chooses', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-06-01'), ['Bedroom']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const changed = readMoveRoomOrder(storage, 'user_a', '2027-06-01');
  assert.deepEqual(changed.order, ['Bedroom']);
  assert.equal(changed.dateChangeOffer?.targetHasOrder, true);
  declineDateChangeCarry(storage, 'user_a', changed.dateChangeOffer!);
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', '2027-06-01').order, ['Bedroom']);

  const storage2 = memoryStorage();
  writeRoomOrder(storage2, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  writeRoomOrder(storage2, 'user_a', scope('user_a', '2027-06-01'), ['Bedroom']);
  readMoveRoomOrder(storage2, 'user_a', '2027-01-10');
  const offer = readMoveRoomOrder(storage2, 'user_a', '2027-06-01').dateChangeOffer!;
  acceptDateChangeCarry(storage2, 'user_a', offer);
  assert.deepEqual(readMoveRoomOrder(storage2, 'user_a', '2027-06-01').order, ['Garage', 'Kitchen']);
});

test('first time a move date is set still carries the undated order automatically, without an offer', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', 'user_a', ['Bedroom', 'Kitchen']);
  readMoveRoomOrder(storage, 'user_a', null);
  const first = readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  assert.deepEqual(first.order, ['Bedroom', 'Kitchen']);
  assert.equal(first.carriedFromUndated, true);
  assert.equal(first.dateChangeOffer, null);
});

test('clearing the move date offers the dated order back to the undated move', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const cleared = readMoveRoomOrder(storage, 'user_a', null);
  assert.ok(cleared.dateChangeOffer);
  assert.deepEqual(cleared.dateChangeOffer?.order, ['Garage']);
  assert.equal(cleared.order, null);
});

test('accepting a stale offer does not overwrite an order another tab saved after the offer appeared', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const offer = readMoveRoomOrder(storage, 'user_a', '2027-06-01').dateChangeOffer!;
  assert.equal(offer.targetHasOrder, false);
  assert.equal(offer.targetOrderAtOffer, null);
  assert.equal(offer.fromDate, '2027-01-10');
  assert.equal(offer.toDate, '2027-06-01');

  // Another tab saves its own order for the new date while this offer is still open.
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-06-01'), ['Bedroom', 'Kitchen', 'Garage']);
  const stale = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(stale.status, 'target-changed');
  if (stale.status !== 'target-changed') return;
  assert.equal(stale.offer.targetHasOrder, true);
  assert.deepEqual(stale.offer.targetOrderAtOffer, ['Bedroom', 'Kitchen', 'Garage']);
  assert.deepEqual(stale.offer.order, ['Garage', 'Kitchen']);
  assert.equal(stale.offer.fromDate, '2027-01-10');
  assert.deepEqual(
    JSON.parse(storage.data[scopedOrderKey('user_a', scope('user_a', '2027-06-01'))]),
    ['Bedroom', 'Kitchen', 'Garage'],
    'the other tab order is left in place'
  );

  // After the warning is shown again, a second accept replaces it only if it has not changed again.
  const confirmed = acceptDateChangeCarry(storage, 'user_a', stale.offer);
  assert.equal(confirmed.status, 'carried');
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', '2027-06-01').order, ['Garage', 'Kitchen']);
});

test('accepting still replaces when the target order is the one the offer already warned about', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-06-01'), ['Bedroom']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const offer = readMoveRoomOrder(storage, 'user_a', '2027-06-01').dateChangeOffer!;
  assert.equal(offer.targetHasOrder, true);
  assert.deepEqual(offer.targetOrderAtOffer, ['Bedroom']);
  const result = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(result.status, 'carried');
  assert.deepEqual(readMoveRoomOrder(storage, 'user_a', '2027-06-01').order, ['Garage', 'Kitchen']);
});

test('changing the date twice without answering still offers the first date and names that date', () => {
  const storage = memoryStorage();
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-03-15'), ['Bedroom']);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  const firstChange = readMoveRoomOrder(storage, 'user_a', '2027-03-15');
  assert.equal(firstChange.dateChangeOffer?.fromDate, '2027-01-10');
  assert.equal(firstChange.dateChangeOffer?.toDate, '2027-03-15');
  const secondChange = readMoveRoomOrder(storage, 'user_a', '2027-09-01');
  assert.ok(secondChange.dateChangeOffer);
  assert.equal(secondChange.dateChangeOffer?.fromDate, '2027-01-10', 'offer still comes from the unanswered first date');
  assert.equal(secondChange.dateChangeOffer?.toDate, '2027-09-01');
  assert.deepEqual(secondChange.dateChangeOffer?.order, ['Garage', 'Kitchen']);
});
