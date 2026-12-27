import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UNPACK_UNDO_KEY,
  forgetUnpackUndo,
  observeMarkedUnpacked,
  parseUnpackUndoMemory,
  pruneDeletedUnpackUndo,
  rememberUnpackPrevious,
  rowUndoDecision,
  unpackUndoKey,
  type UnpackStatus,
  type UnpackUndoMemory,
} from '../../src/lib/unpackChecklist.ts';

const b = (id: string, status: UnpackStatus, updatedAt: string) => ({ id, status, updatedAt });

test('per-box Undo restores the previous status when the box is unchanged', () => {
  let memory = rememberUnpackPrevious({}, 'box1', 'packed');
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
  assert.deepEqual(rowUndoDecision(b('box1', 'unpacked', 't2'), memory), { action: 'restore', status: 'packed' });
});

test('per-box Undo falls back to unloaded when there is no record', () => {
  assert.deepEqual(rowUndoDecision(b('box1', 'unpacked', 't2'), {}), { action: 'restore', status: 'unloaded' });
});

test('per-box Undo skips a box changed in the manifest and later marked unpacked again', () => {
  let memory = rememberUnpackPrevious({}, 'box1', 'packed');
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
  // Manifest changes it to loaded at t3, then it is marked unpacked again at t4.
  memory = observeMarkedUnpacked(memory, [b('box1', 'loaded', 't3')]);
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't4')]);
  assert.equal(memory.box1.markedUpdatedAt, 't2');
  assert.deepEqual(rowUndoDecision(b('box1', 'unpacked', 't4'), memory), { action: 'skip', reason: 'changed' });
});

test('per-box Undo still works before the marked updatedAt has been observed', () => {
  const memory = rememberUnpackPrevious({}, 'box1', 'loaded');
  assert.deepEqual(rowUndoDecision(b('box1', 'unpacked', 't2'), memory), { action: 'restore', status: 'loaded' });
});

test('records for deleted boxes are pruned and others are kept', () => {
  let memory: UnpackUndoMemory = rememberUnpackPrevious({}, 'box1', 'packed');
  memory = rememberUnpackPrevious(memory, 'box2', 'loaded');
  memory = rememberUnpackPrevious(memory, 'gone', 'unloaded');
  const pruned = pruneDeletedUnpackUndo(memory, [{ id: 'box1' }, { id: 'box2' }]);
  assert.deepEqual(Object.keys(pruned).sort(), ['box1', 'box2']);
  assert.equal(pruned.box2.previous, 'loaded');
  assert.equal(pruneDeletedUnpackUndo(pruned, [{ id: 'box1' }, { id: 'box2' }, { id: 'box3' }]), pruned);
  assert.deepEqual(pruneDeletedUnpackUndo(pruned, []), {});
});

test('undo records are stored under a separate key for each user', () => {
  assert.notEqual(unpackUndoKey('user-a'), unpackUndoKey('user-b'));
  assert.notEqual(unpackUndoKey('user-a'), UNPACK_UNDO_KEY);
  assert.equal(unpackUndoKey('user-a'), unpackUndoKey('user-a'));
  // Unusual characters cannot collide with another user's key.
  assert.notEqual(unpackUndoKey('a:b'), unpackUndoKey('a') + ':b');

  const store = new Map<string, string>();
  const save = (user: string, memory: UnpackUndoMemory) => store.set(unpackUndoKey(user), JSON.stringify(memory));
  const load = (user: string) => parseUnpackUndoMemory(store.get(unpackUndoKey(user)) ?? null);
  save('user-a', rememberUnpackPrevious(load('user-a'), 'box1', 'packed'));
  assert.deepEqual(load('user-b'), {});
  save('user-b', rememberUnpackPrevious(load('user-b'), 'box1', 'loaded'));
  assert.equal(load('user-a').box1.previous, 'packed');
  assert.equal(load('user-b').box1.previous, 'loaded');
});

test('quickly marking two boxes keeps both undo records when each save starts from the latest stored value', () => {
  const store = new Map<string, string>();
  const key = unpackUndoKey('user-a');
  // Both clicks start from the same render, where memory is empty.
  const renderSnapshot: UnpackUndoMemory = {};
  const saveFromLatest = (mutate: (latest: UnpackUndoMemory) => UnpackUndoMemory) => {
    const raw = store.get(key);
    const latest = raw === undefined ? renderSnapshot : parseUnpackUndoMemory(raw);
    store.set(key, JSON.stringify(mutate(latest)));
  };
  saveFromLatest((latest) => rememberUnpackPrevious(latest, 'box1', 'packed'));
  saveFromLatest((latest) => rememberUnpackPrevious(latest, 'box2', 'loaded'));
  const stored = parseUnpackUndoMemory(store.get(key) ?? null);
  assert.equal(stored.box1.previous, 'packed');
  assert.equal(stored.box2.previous, 'loaded');

  // Undoing one box from the latest stored value leaves the other record alone.
  saveFromLatest((latest) => forgetUnpackUndo(latest, 'box1'));
  const after = parseUnpackUndoMemory(store.get(key) ?? null);
  assert.equal(after.box1, undefined);
  assert.equal(after.box2.previous, 'loaded');

  // The old approach, saving from the render snapshot, is what dropped a record.
  const stale1 = rememberUnpackPrevious(renderSnapshot, 'box1', 'packed');
  const stale2 = rememberUnpackPrevious(renderSnapshot, 'box2', 'loaded');
  assert.equal(stale1.box2, undefined);
  assert.equal(stale2.box1, undefined);
});
