import assert from 'node:assert/strict';
import test from 'node:test';
import {ByteCache} from '../packages/crt-shader/cache.js';

// The context-loss contract depends on bulk draining being total and safe:
// every cache must report zero bytes/entries after loss/dispose, and a failing
// GPU release callback must not prevent the rest from being released.
test('ByteCache.clear drains accounting and isolates throwing disposers', () => {
  const released = [];
  const cache = new ByteCache(1024, value => {
    released.push(value.id);
    if (value.boom) throw new Error(`release failed for ${value.id}`);
  });
  assert.equal(cache.set('frame', {id: 'frame'}, 400), true);
  assert.equal(cache.set('target', {id: 'target', boom: true}, 300), true);
  assert.equal(cache.set('source', {id: 'source'}, 200), true);
  assert.equal(cache.bytes, 900);
  assert.equal(cache.items.size, 3);

  assert.doesNotThrow(() => cache.clear());
  assert.equal(cache.bytes, 0, 'byte accounting returns to zero');
  assert.equal(cache.items.size, 0, 'all entries are removed');
  assert.deepEqual(released.sort(), ['frame', 'source', 'target'], 'each resource is released exactly once');

  // Repeated draining (double dispose / loss handler races) is a no-op.
  assert.doesNotThrow(() => cache.clear());
  assert.deepEqual(released.sort(), ['frame', 'source', 'target']);
  assert.equal(cache.bytes, 0);
});

test('ByteCache LRU eviction and read-through stay intact after hardening', () => {
  const cache = new ByteCache(10, () => {});
  cache.set('a', {id: 'a'}, 6);
  cache.set('b', {id: 'b'}, 4); // total 10, order a -> b
  cache.set('c', {id: 'c'}, 1); // a is oldest; evict a (6), then fit c
  assert.equal(cache.items.has('a'), false, 'least-recently used entry evicted');
  assert.equal(cache.items.has('b'), true);
  assert.equal(cache.items.has('c'), true);
  assert.equal(cache.bytes, 5);
  assert.equal(cache.get('missing'), undefined);

  const refreshed = new ByteCache(10, () => {});
  refreshed.set('a', {id: 'a'}, 6);
  refreshed.set('b', {id: 'b'}, 4);
  assert.equal(refreshed.get('a')?.id, 'a', 'get refreshes LRU order');
  refreshed.set('c', {id: 'c'}, 1); // b is now the oldest
  assert.equal(refreshed.items.has('b'), false, 'refreshed entry survives; older b evicted');
  assert.equal(refreshed.items.has('a'), true);
  assert.equal(refreshed.items.has('c'), true);

  cache.clear();
  assert.equal(cache.bytes, 0);
  assert.equal(cache.items.size, 0);
});
