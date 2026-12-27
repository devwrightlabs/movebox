import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bannerUndoDecision,
  forgetUnpackUndo,
  observeMarkedUnpacked,
  parseUnpackUndoMemory,
  rememberUnpackPrevious,
  rowUndoStatus,
  type UnpackStatus,
  type UnpackUndoMemory,
} from '../../src/lib/unpackChecklist.ts';

const b = (id: string, status: UnpackStatus, updatedAt: string) => ({ id, status, updatedAt });

test('an unpacked box Undo restores packed, loaded, or unloaded as it was before', () => {
  for (const previous of ['packed', 'loaded', 'unloaded'] as UnpackStatus[]) {
    let memory: UnpackUndoMemory = {};
    memory = rememberUnpackPrevious(memory, 'box1', previous);
    memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
    assert.equal(rowUndoStatus(memory, 'box1'), previous);
  }
});

test('an unpacked box with no remembered previous status falls back to unloaded', () => {
  assert.equal(rowUndoStatus({}, 'box1'), 'unloaded');
  // A box already unpacked cannot be its own previous status.
  assert.deepEqual(rememberUnpackPrevious({}, 'box1', 'unpacked'), {});
});

test('remembered previous statuses survive a reload and ignore corrupt storage', () => {
  const memory = rememberUnpackPrevious({}, 'box1', 'loaded');
  const reloaded = parseUnpackUndoMemory(JSON.stringify(memory));
  assert.equal(rowUndoStatus(reloaded, 'box1'), 'loaded');
  assert.deepEqual(parseUnpackUndoMemory('not json'), {});
  assert.deepEqual(parseUnpackUndoMemory('{"box1":{"previous":"flying"}}'), {});
  assert.deepEqual(parseUnpackUndoMemory(null), {});
  assert.deepEqual(forgetUnpackUndo(reloaded, 'box1'), {});
});

test('banner Undo restores the previous status when the box is unchanged', () => {
  let memory = rememberUnpackPrevious({}, 'box1', 'packed');
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
  assert.deepEqual(bannerUndoDecision(b('box1', 'unpacked', 't2'), { id: 'box1', previous: 'packed' }, memory), {
    action: 'restore',
    status: 'packed',
  });
  memory = rememberUnpackPrevious({}, 'box2', 'loaded');
  memory = observeMarkedUnpacked(memory, [b('box2', 'unpacked', 't5')]);
  assert.deepEqual(bannerUndoDecision(b('box2', 'unpacked', 't5'), { id: 'box2', previous: 'loaded' }, memory), {
    action: 'restore',
    status: 'loaded',
  });
});

test('banner Undo skips a box whose status changed after it was marked unpacked', () => {
  let memory = rememberUnpackPrevious({}, 'box1', 'loaded');
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
  for (const later of ['loaded', 'packed', 'unloaded'] as UnpackStatus[]) {
    assert.deepEqual(bannerUndoDecision(b('box1', later, 't3'), { id: 'box1', previous: 'loaded' }, memory), {
      action: 'skip',
      reason: 'changed',
    });
  }
});

test('banner Undo skips a box edited after it was marked unpacked even if it is unpacked again', () => {
  let memory = rememberUnpackPrevious({}, 'box1', 'packed');
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't2')]);
  // Changed to loaded at t3, then marked unpacked again elsewhere at t4.
  memory = observeMarkedUnpacked(memory, [b('box1', 'unpacked', 't4')]);
  assert.equal(memory.box1.markedUpdatedAt, 't2', 'later observations do not replace the first one');
  assert.deepEqual(bannerUndoDecision(b('box1', 'unpacked', 't4'), { id: 'box1', previous: 'packed' }, memory), {
    action: 'skip',
    reason: 'changed',
  });
});

test('banner Undo skips a box that was removed', () => {
  const memory = rememberUnpackPrevious({}, 'box1', 'packed');
  assert.deepEqual(bannerUndoDecision(undefined, { id: 'box1', previous: 'packed' }, memory), {
    action: 'skip',
    reason: 'missing',
  });
});

test('banner Undo still works before the marked updatedAt has been observed', () => {
  const memory = rememberUnpackPrevious({}, 'box1', 'loaded');
  assert.deepEqual(bannerUndoDecision(b('box1', 'unpacked', 't2'), { id: 'box1', previous: 'loaded' }, memory), {
    action: 'restore',
    status: 'loaded',
  });
});
