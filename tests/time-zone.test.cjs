const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

function follow(isMainThread) {
  let zone = 'America/Los_Angeles', cached = zone, tick = null, resets = 0, changes = 0;
  const observers = new Map();
  loader({
    NSTimeZone: { resetSystemTimeZone() { cached = zone; }, get systemTimeZone() { return { name: cached }; } },
    NSThread: { isMainThread },
    NSSystemTimeZoneDidChangeNotification: 'zone', UIApplicationDidBecomeActiveNotification: 'active',
    NSOperationQueue: { mainQueue: {} },
    NSNotificationCenter: { defaultCenter: { addObserverForNameObjectQueueUsingBlock: (name, _object, _queue, block) => observers.set(name, block) } },
    __dateTimeConfigurationChangeNotification() { resets++; },
    setInterval(fn) { tick = fn; },
  })('app/native/time-zone.ios.ts').followTimeZone(() => { assert.equal(resets, changes + 1, 'local time is right before the repaint'); changes++; });
  return { observers, tick: () => tick(), travel(to) { zone = to; }, changes: () => changes };
}

test('a new time zone is noticed at once on the main thread, and only once', () => {
  const f = follow(true);
  f.observers.get('active')();
  assert.equal(f.changes(), 0, 'coming back to the app alone changes nothing');
  f.travel('Europe/London');
  f.observers.get('zone')();
  f.observers.get('active')();
  f.tick();
  assert.equal(f.changes(), 1);
});

test('a worker, which hears no notifications, looks by itself', () => {
  const f = follow(false);
  assert.equal(f.observers.size, 0);
  f.travel('Asia/Tokyo');
  f.tick(); f.tick();
  assert.equal(f.changes(), 1);
});
