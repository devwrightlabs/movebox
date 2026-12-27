import test from 'node:test';
import assert from 'node:assert/strict';

class MemoryStorage {
  private data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return Array.from(this.data.keys())[i] ?? null;
  }
  getItem(k: string) {
    return this.data.has(k) ? (this.data.get(k) as string) : null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, String(v));
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  clear() {
    this.data.clear();
  }
}

const storage = new MemoryStorage();
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = storage;

const { saveOfflineManifest, loadOfflineManifest, clearOfflineManifests, offlineManifestKey } = await import(
  '../../src/lib/api.ts'
);
const { UNPACK_UNDO_KEY, unpackUndoKey } = await import('../../src/lib/unpackChecklist.ts');

const LEGACY = 'movebox_offline_manifest_v1';
const box = (id: string, owner: string) =>
  ({ id, boxCode: id.toUpperCase(), ownerId: owner, room: 'Kitchen', items: [owner + ' secret'], notes: '' }) as never;

test('offline manifest is stored under a separate key for each user', () => {
  assert.notEqual(offlineManifestKey('user-a'), offlineManifestKey('user-b'));
  assert.notEqual(offlineManifestKey('user-a'), LEGACY);
  assert.notEqual(offlineManifestKey('a:b'), offlineManifestKey('a') + ':b');
});

test('a second account does not see the first account\'s cached boxes', () => {
  storage.clear();
  saveOfflineManifest('user-a', [box('a1', 'user-a'), box('a2', 'user-a')]);
  assert.equal(loadOfflineManifest('user-a')?.boxes.length, 2);
  // User B loads boxes while offline / the request fails: nothing of A's is returned.
  assert.equal(loadOfflineManifest('user-b'), null);
  saveOfflineManifest('user-b', [box('b1', 'user-b')]);
  assert.deepEqual(loadOfflineManifest('user-b')?.boxes.map((b) => b.id), ['b1']);
  assert.deepEqual(loadOfflineManifest('user-a')?.boxes.map((b) => b.id), ['a1', 'a2']);
});

test('the old shared cache is never shown to anyone and is deleted', () => {
  storage.clear();
  storage.setItem(LEGACY, JSON.stringify({ updatedAt: 'x', boxes: [box('a1', 'user-a')] }));
  assert.equal(loadOfflineManifest('user-b'), null);
  assert.equal(storage.getItem(LEGACY), null);

  storage.setItem(LEGACY, JSON.stringify({ updatedAt: 'x', boxes: [box('a1', 'user-a')] }));
  saveOfflineManifest('user-b', [box('b1', 'user-b')]);
  assert.equal(storage.getItem(LEGACY), null);
  assert.equal(loadOfflineManifest('user-a'), null);
});

test('sign-out clears every cached offline manifest on the device', () => {
  storage.clear();
  saveOfflineManifest('user-a', [box('a1', 'user-a')]);
  saveOfflineManifest('user-b', [box('b1', 'user-b')]);
  storage.setItem(LEGACY, JSON.stringify({ boxes: [box('a1', 'user-a')] }));
  storage.setItem('movebox_session_token', 'keep-check');
  storage.setItem(unpackUndoKey('user-a'), '{}');
  clearOfflineManifests();
  assert.equal(loadOfflineManifest('user-a'), null);
  assert.equal(storage.getItem(offlineManifestKey('user-a')), null);
  assert.equal(storage.getItem(offlineManifestKey('user-b')), null);
  assert.equal(storage.getItem(LEGACY), null);
  // Unrelated keys are left alone.
  assert.equal(storage.getItem('movebox_session_token'), 'keep-check');
  assert.equal(storage.getItem(unpackUndoKey('user-a')), '{}');
});

test('a missing user id never reads or writes a cache', () => {
  storage.clear();
  saveOfflineManifest('', [box('a1', 'user-a')]);
  assert.equal(storage.length, 0);
  assert.equal(loadOfflineManifest(''), null);
});

test('the old shared undo key is distinct from per-user undo keys', () => {
  assert.equal(UNPACK_UNDO_KEY, 'movebox-unpack-undo-memory');
  assert.notEqual(unpackUndoKey('user-a'), UNPACK_UNDO_KEY);
});
