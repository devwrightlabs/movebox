import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLoadOrder,
  defaultUnloadRooms,
  formatMissingSweepText,
  moveRoom,
  sweepMissingBoxes,
  type MoveBoxLike,
} from '../../src/lib/moveDayPlan.ts';

const boxes: MoveBoxLike[] = [
  { boxCode: 'BOX-001', room: 'Garage', priorities: ['storage'], isHeavy: true, status: 'packed' },
  { boxCode: 'BOX-002', room: 'Kitchen', priorities: ['night1'], isHeavy: false, status: 'loaded' },
  { boxCode: 'BOX-003', room: 'Bedroom', priorities: [], isHeavy: false, status: 'unloaded' },
  { boxCode: 'BOX-004', room: 'Kitchen', priorities: ['fragile'], isHeavy: false, status: 'unpacked' },
];

test('night 1 rooms are unloaded first', () => {
  assert.equal(defaultUnloadRooms(boxes)[0], 'Kitchen');
});

test('load order puts night 1 boxes last among non-fragile boxes so they come off first', () => {
  const steps = buildLoadOrder(boxes, defaultUnloadRooms(boxes));
  assert.equal(steps.length, 4);
  const nonFragile = steps.filter((step) => !step.fragile);
  assert.equal(nonFragile[nonFragile.length - 1].boxCode, 'BOX-002');
  assert.match(nonFragile[nonFragile.length - 1].reason, /Night 1/);
  assert.equal(steps[steps.length - 1].boxCode, 'BOX-004');
  assert.equal(steps[0].loadOrder, 1);
});

test('room reorder swaps neighbors and ignores edges', () => {
  assert.deepEqual(moveRoom(['Kitchen', 'Bedroom', 'Garage'], 'Bedroom', -1), ['Bedroom', 'Kitchen', 'Garage']);
  assert.deepEqual(moveRoom(['Kitchen', 'Bedroom'], 'Kitchen', -1), ['Kitchen', 'Bedroom']);
});

test('missing sweep separates boxes still on the truck from boxes not loaded', () => {
  const sweep = sweepMissingBoxes(boxes);
  assert.deepEqual(sweep.stillOnTruck.map((b) => b.boxCode), ['BOX-002']);
  assert.deepEqual(sweep.notLoaded.map((b) => b.boxCode), ['BOX-001']);
  assert.equal(sweep.missingCount, 2);
  assert.match(sweep.summary, /2 boxes not yet/);
  assert.match(formatMissingSweepText(sweep), /Still on the truck: BOX-002/);
});

test('missing sweep reports success when every box arrived', () => {
  const sweep = sweepMissingBoxes(boxes.map((b) => ({ ...b, status: 'unloaded' as const })));
  assert.equal(sweep.missingCount, 0);
  assert.match(sweep.summary, /Nothing is still missing/);
});

test('missing sweep empty manifest', () => {
  assert.match(sweepMissingBoxes([]).summary, /No boxes yet/);
});
