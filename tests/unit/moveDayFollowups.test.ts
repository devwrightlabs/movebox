import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEGACY_ORDER_KEY,
  buildLoadOrder,
  defaultUnloadRooms,
  findCrushRisks,
  readRoomOrder,
  scopedOrderKey,
  topLayerPlan,
  writeRoomOrder,
  moveScopeId,
  type MoveBoxLike,
  type OrderStorage,
} from '../../src/lib/moveDayPlan.ts';

const boxes: MoveBoxLike[] = [
  { boxCode: 'BOX-001', room: 'Garage', priorities: ['storage'], isHeavy: true, status: 'packed' },
  { boxCode: 'BOX-002', room: 'Kitchen', priorities: ['night1'], isHeavy: false, status: 'loaded' },
  { boxCode: 'BOX-003', room: 'Bedroom', priorities: [], isHeavy: false, status: 'unloaded' },
  { boxCode: 'BOX-004', room: 'Kitchen', priorities: ['fragile'], isHeavy: false, status: 'unpacked' },
];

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

test('fragile boxes are loaded last so they ride on top', () => {
  const steps = buildLoadOrder(boxes, defaultUnloadRooms(boxes));
  assert.equal(steps[steps.length - 1].boxCode, 'BOX-004');
  assert.equal(steps[steps.length - 1].fragile, true);
  assert.match(steps[steps.length - 1].reason, /load last, keep on top/);
  const night1 = steps.find((s) => s.boxCode === 'BOX-002');
  assert.ok(night1);
  assert.equal(night1!.loadOrder, steps.length - 1);
  assert.match(night1!.reason, /Night 1/);
  assert.equal(steps[0].boxCode, 'BOX-001');
  assert.equal(steps[0].heavy, true);
});

test('planned load order has no crush risk, and a heavy box on a fragile box is flagged', () => {
  const steps = buildLoadOrder(boxes, defaultUnloadRooms(boxes));
  assert.deepEqual(findCrushRisks(steps), []);
  const top = topLayerPlan(steps);
  assert.deepEqual(top.fragileCodes, ['BOX-004']);
  assert.deepEqual(top.night1Codes, ['BOX-002']);
  assert.match(top.summary, /Top layer, loaded last: BOX-004/);

  const risky = [
    { loadOrder: 1, boxCode: 'BOX-004', room: 'Kitchen', reason: 'Fragile', heavy: false, fragile: true },
    { loadOrder: 2, boxCode: 'BOX-001', room: 'Garage', reason: 'Heavy', heavy: true, fragile: false },
  ];
  const risks = findCrushRisks(risky);
  assert.equal(risks.length, 1);
  assert.equal(risks[0].fragileCode, 'BOX-004');
  assert.equal(risks[0].heavyCode, 'BOX-001');
});

test('unload order is scoped per user and move', () => {
  const storage = memoryStorage();
  const moveA = moveScopeId({ id: 'user_a', moveDate: '2026-12-30' });
  const moveB = moveScopeId({ id: 'user_a', moveDate: '2027-02-01' });
  writeRoomOrder(storage, 'user_a', moveA, ['Kitchen', 'Garage']);
  writeRoomOrder(storage, 'user_b', moveScopeId({ id: 'user_b', moveDate: null }), ['Garage']);
  assert.deepEqual(readRoomOrder(storage, 'user_a', moveA), ['Kitchen', 'Garage']);
  assert.deepEqual(readRoomOrder(storage, 'user_a', moveB), null);
  assert.deepEqual(readRoomOrder(storage, 'user_b', moveScopeId({ id: 'user_b', moveDate: null })), ['Garage']);
  assert.notEqual(scopedOrderKey('user_a', moveA), scopedOrderKey('user_b', moveA));
});

test('legacy shared order is adopted once, then not inherited by another user', () => {
  const storage = memoryStorage({ [LEGACY_ORDER_KEY]: JSON.stringify(['Bedroom', 'Kitchen']) });
  const moveA = moveScopeId({ id: 'user_a', moveDate: null });
  assert.deepEqual(readRoomOrder(storage, 'user_a', moveA), ['Bedroom', 'Kitchen']);
  assert.equal(storage.getItem(LEGACY_ORDER_KEY), null);
  assert.deepEqual(readRoomOrder(storage, 'user_a', moveA), ['Bedroom', 'Kitchen']);
  assert.equal(readRoomOrder(storage, 'user_b', moveScopeId({ id: 'user_b', moveDate: null })), null);
});

test('corrupt saved order is ignored', () => {
  const storage = memoryStorage({
    [scopedOrderKey('user_a', 'user_a')]: '{not json',
    [LEGACY_ORDER_KEY]: JSON.stringify({ nope: true }),
  });
  assert.equal(readRoomOrder(storage, 'user_a', 'user_a'), null);
});
