import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptDateChangeCarry,
  moveScopeId,
  readMoveRoomOrder,
  readReplaceUndo,
  scopedOrderKey,
  undoDateChangeReplace,
  writeRoomOrder,
  type OrderStorage,
} from '../../src/lib/moveDayPlan.ts';
import { buildUnpackChecklist, type UnpackBoxLike } from '../../src/lib/unpackChecklist.ts';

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
const june = (st: OrderStorage) => st.getItem(scopedOrderKey('user_a', scope('user_a', '2027-06-01')));

function offerFromJanuary(storage: OrderStorage, targetOrder?: string[]) {
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Garage', 'Kitchen']);
  if (targetOrder) writeRoomOrder(storage, 'user_a', scope('user_a', '2027-06-01'), targetOrder);
  readMoveRoomOrder(storage, 'user_a', '2027-01-10');
  return readMoveRoomOrder(storage, 'user_a', '2027-06-01').dateChangeOffer!;
}

test('accepting re-reads the source order and asks again when it changed elsewhere', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage);
  writeRoomOrder(storage, 'user_a', scope('user_a', '2027-01-10'), ['Kitchen', 'Garage', 'Attic']);
  const result = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(result.status, 'source-changed');
  if (result.status !== 'source-changed') return;
  assert.deepEqual(result.offer.order, ['Kitchen', 'Garage', 'Attic']);
  assert.equal(june(storage), null, 'stale source order is not written');
  const confirmed = acceptDateChangeCarry(storage, 'user_a', result.offer);
  assert.equal(confirmed.status, 'carried');
  assert.deepEqual(JSON.parse(june(storage)!), ['Kitchen', 'Garage', 'Attic']);
});

test('accepting does not carry a source order that was removed elsewhere', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage);
  storage.removeItem(scopedOrderKey('user_a', scope('user_a', '2027-01-10')));
  const result = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(result.status, 'source-missing');
  assert.equal(june(storage), null);
});

test('a carry that replaces a saved order can be undone', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage, ['Bedroom', 'Office']);
  const result = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(result.status, 'carried');
  if (result.status !== 'carried') return;
  assert.ok(result.undo);
  assert.deepEqual(JSON.parse(june(storage)!), ['Garage', 'Kitchen']);
  const moveId = scope('user_a', '2027-06-01');
  assert.deepEqual(readReplaceUndo(storage, 'user_a', moveId)?.replacedOrder, ['Bedroom', 'Office']);
  const undone = undoDateChangeReplace(storage, 'user_a', moveId);
  assert.equal(undone.status, 'restored');
  assert.deepEqual(JSON.parse(june(storage)!), ['Bedroom', 'Office']);
  assert.equal(readReplaceUndo(storage, 'user_a', moveId), null);
});

test('a carry into a date with no saved order offers no undo', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage);
  const result = acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(result.status, 'carried');
  if (result.status !== 'carried') return;
  assert.equal(result.undo, null);
  assert.equal(readReplaceUndo(storage, 'user_a', scope('user_a', '2027-06-01')), null);
});

test('undo does not overwrite an order edited after the replacement', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage, ['Bedroom', 'Office']);
  acceptDateChangeCarry(storage, 'user_a', offer);
  const moveId = scope('user_a', '2027-06-01');
  writeRoomOrder(storage, 'user_a', moveId, ['Kitchen', 'Garage']);
  assert.equal(readReplaceUndo(storage, 'user_a', moveId), null, 'undo hidden after a later edit');
  const undone = undoDateChangeReplace(storage, 'user_a', moveId);
  assert.equal(undone.status, 'changed-since');
  assert.deepEqual(JSON.parse(june(storage)!), ['Kitchen', 'Garage']);
});

test('undo is kept per user', () => {
  const storage = memoryStorage();
  const offer = offerFromJanuary(storage, ['Bedroom']);
  acceptDateChangeCarry(storage, 'user_a', offer);
  assert.equal(readReplaceUndo(storage, 'user_b', scope('user_b', '2027-06-01')), null);
});

const box = (
  id: string,
  room: string,
  priorities: string[],
  status: UnpackBoxLike['status']
): UnpackBoxLike => ({ id, boxCode: 'BOX-' + id, room, items: ['thing'], priorities, status });

test('unpacking checklist groups by room, leads with sealed Night 1 boxes, and nudges', () => {
  const checklist = buildUnpackChecklist([
    box('001', 'Garage', [], 'unloaded'),
    box('002', 'Kitchen', ['night1'], 'unloaded'),
    box('003', 'Kitchen', [], 'unpacked'),
    box('004', 'Bedroom', [], 'unpacked'),
    box('005', 'Kitchen', ['night1'], 'loaded'),
  ]);
  assert.equal(checklist.totalBoxes, 5);
  assert.equal(checklist.unpackedBoxes, 2);
  assert.deepEqual(checklist.rooms.map((r) => r.room), ['Kitchen', 'Garage', 'Bedroom']);
  const kitchen = checklist.rooms[0];
  assert.equal(kitchen.percent, 33);
  assert.equal(kitchen.sealedNight1, 2);
  assert.deepEqual(kitchen.boxes.map((b) => b.boxCode), ['BOX-002', 'BOX-005', 'BOX-003']);
  assert.match(kitchen.nudge || '', /Night 1/);
  assert.deepEqual(checklist.openFirstQueue.map((b) => b.boxCode), ['BOX-002']);
  assert.deepEqual(checklist.openFirstNotArrived.map((b) => b.boxCode), ['BOX-005']);
  assert.equal(checklist.nextRoom, 'Kitchen');
  assert.match(checklist.summary, /Night 1 box is in the new home and still sealed/);
});

test('unpacking checklist handles empty and finished moves', () => {
  assert.match(buildUnpackChecklist([]).summary, /No boxes yet/);
  const done = buildUnpackChecklist([box('001', 'Kitchen', ['night1'], 'unpacked')]);
  assert.equal(done.summary, 'Every box is unpacked. Nice work.');
  assert.equal(done.nextRoom, null);
  assert.equal(done.rooms[0].complete, true);
});
