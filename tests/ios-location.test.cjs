const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const flush = () => new Promise(resolve => setImmediate(resolve));

function nativeLocation() {
  const instances = [];
  const FaceclawLocationUpdates = { new() {
    const value = { stopped: 0, startOnce() { this.once = true; }, startTracking(activity) { this.activity = activity; }, changeActivityEffort(activity, effort) { this.activity = activity; this.effort = effort; },
      stop() { this.stopped++; this.eventHandler = null; } };
    instances.push(value); return value;
  } };
  return { instances, load: loader({ FaceclawLocationUpdates }) };
}
const fix = { latitude: 37.7, longitude: -122.4, accuracyMeters: 8, bearingDeg: null, speedMps: null, timestampMs: 1234 };

test('iOS one-shot location resolves a fix, rejects native errors, and releases each provider', async () => {
  const h = nativeLocation(), api = h.load('app/native/location.ios.ts');
  const result = api.getCurrentLocation(), native = h.instances[0];
  assert.equal(native.once, true);
  native.eventHandler(JSON.stringify(fix));
  assert.deepEqual({ ...await result }, fix); assert.ok(native.stopped);
  const denied = api.getCurrentLocation();
  h.instances[1].eventHandler(JSON.stringify({ error: 'Permission denied' }));
  await assert.rejects(denied, /Permission denied/);
  assert.ok(h.instances[1].stopped);
});

test('iOS tracking preserves unavailable course/speed and ignores callbacks after stop or restart', () => {
  const h = nativeLocation(), api = h.load('app/native/location-tracker.ios.ts'), fixes = [], errors = [];
  const tracker = new api.LocationTracker({ onLocation: fix => fixes.push(fix), onError: error => errors.push(error) });
  tracker.start(1000, 'drive'); tracker.start(1000);
  assert.equal(h.instances.length, 1); assert.equal(h.instances[0].activity, 'drive');
  tracker.setActivity('ride', 'relaxed'); assert.deepEqual([h.instances[0].activity, h.instances[0].effort], ['ride', 'relaxed']);
  const old = h.instances[0].eventHandler;
  old(JSON.stringify(fix)); tracker.stop(); old(JSON.stringify(fix)); tracker.start(); old(JSON.stringify(fix));
  assert.equal(fixes.length, 1); assert.equal(fixes[0].bearingDeg, null);
  h.instances[1].eventHandler(JSON.stringify({ error: 'Location disabled' }));
  assert.equal(tracker.isRunning(), false); assert.deepEqual(errors, ['Location disabled']);
});

test('Navigate worker routes sensor callbacks by stream id and receives true-north correction', () => {
  const messages = [], fixes = [], headings = [];
  const api = loader({ global: { postMessage: message => messages.push(message) } })('app/apps/navigate/navigation-sensors.ios.ts');
  const tracker = new api.LocationTracker({ onLocation: fix => fixes.push(fix), onError() {} });
  tracker.start(); const first = messages.at(-1).request.id;
  tracker.stop(); tracker.start(); const second = messages.at(-1).request.id;
  api.handleNavigationSensorEvent({ kind: 'location', id: first, location: fix });
  api.handleNavigationSensorEvent({ kind: 'location', id: second, location: fix });
  assert.equal(fixes.length, 1);
  const off = api.addCompassListener(event => headings.push(event));
  api.handleNavigationSensorEvent({ kind: 'compass', event: { command: 15, headingDegrees: 123 }, declination: 12 });
  assert.equal(api.magneticDeclinationDegrees(37.7, -122.4), 12);
  off(); api.handleNavigationSensorEvent({ kind: 'compass', event: {}, declination: null });
  assert.equal(headings.length, 1); tracker.stop();
});

function sensorHost(access = 'always') {
  const trackers = [], holds = [], replies = [], timers = new Map();
  let compass, accessListener = null, settingsOpened = 0;
  class Tracker {
    constructor(callbacks) { this.callbacks = callbacks; this.tuned = []; trackers.push(this); }
    start(_ms, activity) { this.started = true; this.activity = activity; }
    stop() { this.stopped = true; }
    setActivity(activity, effort) { this.activity = activity; this.effort = effort; }
  }
  const maps = [];
  const FaceclawMaps = Object.fromEntries(['searchLatitudeLongitudeRadiusCompletion', 'routesFromLatitudeFromLongitudeToLatitudeToLongitudeCompletion', 'travelTimeFromLatitudeFromLongitudeToLatitudeToLongitudeCompletion']
    .map(name => [name, (...args) => { const answer = args.pop(); maps.push([name.split(/(?=[LF])/)[0], ...args]); answer('{}'); }]));
  const api = loader({ FaceclawMaps, setTimeout: (run, ms) => { timers.set(run, ms); return run; }, clearTimeout: run => timers.delete(run) }, {
    './location-tracker.ios': { LocationTracker: Tracker },
    './location-permissions.ios': { locationAccess: () => h.access, onLocationAccessChanged: fn => { accessListener = fn; }, openLocationSettings: () => { settingsOpened++; } },
    './compass.ios': { setCompassEnabled: (on, owner) => holds.push([on, owner]),
      addCompassListener: fn => { compass = fn; return () => { compass = null; }; } },
    '../apps/compass/declination': { refreshDeclination() {}, getDeclinationDegrees: () => 12.5 },
  })('app/native/ios-navigation-sensors.ts');
  const h = { access, host: new api.IosNavigationSensors(event => replies.push(event)), trackers, holds, replies, maps, timers,
    changeAccess: now => { h.access = now; accessListener?.(now); }, isWatching: () => accessListener !== null, settingsOpened: () => settingsOpened,
    heading: () => compass?.({ command: 15, headingDegrees: 90 }) };
  return h;
}
test('refused permission, waiting for the phone and a change of travel mode reach the right stream', () => {
  const h = sensorHost('in-use'); h.host.handle({ action: 'start', id: 1, intervalMs: 1000, activity: 'walk' });
  h.trackers[0].callbacks.onError('off', 'denied');
  assert.deepEqual([h.replies[0].kind, h.replies[0].id, h.replies[0].code], ['error', 1, 'denied']);
  h.host.handle({ action: 'start', id: 2, intervalMs: 1000, activity: 'walk' });
  h.trackers[1].callbacks.onWaitingForPhone(); assert.equal(h.replies[1].kind, 'waiting-for-phone');
  h.host.handle({ action: 'activity', id: 2, activity: 'ride', effort: 'relaxed' }); assert.deepEqual([h.trackers[1].activity, h.trackers[1].effort], ['ride', 'relaxed']);
  h.host.handle({ action: 'activity', id: 1, activity: 'drive', effort: 'precise' }); assert.equal(h.trackers[1].activity, 'ride');
  h.host.handle({ action: 'stop', id: 2 }); assert.equal(h.trackers[1].stopped, true, 'nothing to keep on standby while it waits');
});
test('with While Using permission a stopped stream stays on standby, so the next route starts behind the lock', () => {
  const h = sensorHost('in-use'); h.host.handle({ action: 'start', id: 1, intervalMs: 1000, activity: 'drive' });
  h.trackers[0].callbacks.onLocation(fix); h.host.handle({ action: 'stop', id: 1 });
  assert.equal(h.trackers[0].stopped, undefined); assert.equal(h.trackers[0].effort, 'standby'); assert.equal(h.timers.size, 1);
  h.trackers[0].callbacks.onLocation(fix); assert.equal(h.replies.length, 1, 'nobody is told on standby');
  h.host.handle({ action: 'start', id: 2, intervalMs: 1000, activity: 'walk' });
  assert.equal(h.trackers.length, 1); assert.deepEqual([h.trackers[0].activity, h.trackers[0].effort], ['walk', 'precise']); assert.equal(h.timers.size, 0);
  h.trackers[0].callbacks.onLocation(fix); assert.equal(h.replies[1].id, 2);
  h.host.handle({ action: 'stop', id: 2 }); const [[expire, ms]] = [...h.timers]; assert.equal(ms, 600_000); expire();
  assert.equal(h.trackers[0].stopped, true, 'not for ever');
  h.host.handle({ action: 'start', id: 3, intervalMs: 1000 }); h.host.handle({ action: 'stop', id: 3 }); h.host.stop();
  assert.equal(h.trackers[1].stopped, true, 'closing Navigate ends standby'); assert.equal(h.timers.size, 0);
});
test('with Always a stopped stream just stops', () => {
  const h = sensorHost('always'); h.host.handle({ action: 'start', id: 1, intervalMs: 1000 }); h.host.handle({ action: 'stop', id: 1 });
  assert.equal(h.trackers[0].stopped, true); assert.equal(h.timers.size, 0);
});
test('what Settings allow is told at once and on every change, until Navigate closes', () => {
  const h = sensorHost('in-use'); h.host.handle({ action: 'access' }); h.changeAccess('always');
  assert.deepEqual(h.replies.map(reply => [reply.kind, reply.access]), [['access', 'in-use'], ['access', 'always']]);
  h.host.handle({ action: 'open-settings' }); assert.equal(h.settingsOpened(), 1);
  h.host.stop(); assert.equal(h.isWatching(), false);
});
test('maps questions go to MapKit without needing GPS, and answers carry their id', () => {
  const h = sensorHost(), a = { latitude: 1, longitude: 2 }, b = { latitude: 3, longitude: 4 };
  h.host.handle({ action: 'maps', id: 7, query: { kind: 'search', query: 'cafe', near: a, radiusMeters: 500 } });
  h.host.handle({ action: 'maps', id: 8, query: { kind: 'routes', mode: 'bike', from: a, to: b } });
  h.host.handle({ action: 'maps', id: 9, query: { kind: 'travel-time', mode: 'transit', from: a, to: b } });
  assert.deepEqual(h.maps, [['search', 'cafe', 1, 2, 500], ['routes', 'bike', 1, 2, 3, 4], ['travelTime', 'transit', 1, 2, 3, 4]]);
  assert.equal(JSON.stringify(h.replies), JSON.stringify([7, 8, 9].map(id => ({ kind: 'maps', id, json: '{}' }))));
  assert.equal(h.trackers.length, 0);
});
test('Navigate host releases GPS and compass together and ignores an old stream error', () => {
  const h = sensorHost(); h.host.handle({ action: 'start', id: 1, intervalMs: 1000 });
  h.host.handle({ action: 'compass', enabled: true }); h.heading();
  assert.equal(h.replies[0].declination, 12.5);
  h.trackers[0].callbacks.onLocation(fix); assert.equal(h.replies[1].kind, 'location');
  h.host.stop(); h.trackers[0].callbacks.onError('late error'); h.heading();
  assert.equal(h.replies.length, 2); assert.equal(h.trackers[0].stopped, true);
  assert.deepEqual(h.holds.at(-1), [false, 'worker:navigate']);
});

test('Weather uses the portable location provider and preserves NWS parsing', async () => {
  const requests = [], timers = new Set(); let permission = true;
  const period = { name: 'Today', temperature: 70, temperatureUnit: 'F', shortForecast: 'Sunny', windSpeed: '5 mph', windDirection: 'W' };
  const api = loader({ setTimeout: fn => { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn) }, {
    './location-permissions': { hasLocationPermission: () => permission },
    './settings-store': { getStringSetting: (_key, fallback) => fallback, setStringSetting() {} },
    './location': { getCurrentLocation: async () => fix },
    './reverse-geocode': { reverseGeocode: async () => null },
    '../version': { USER_AGENT: 'test' },
    '../util/http': { fetchWithUserAgent: async url => { requests.push(url); return { ok: true, json: async () =>
      url.includes('/points/') ? { properties: { forecast: 'https://fixture/forecast', relativeLocation: { properties: { city: 'San Francisco', state: 'CA' } } } }
        : { properties: { periods: [period] } } }; } },
  })('app/native/weather.ts');
  const bridge = new api.WeatherBridge(); bridge.start(); await bridge.refreshNow();
  assert.equal(bridge.snapshot().phase, 'ready'); assert.equal(bridge.snapshot().current.temperatureF, 70);
  assert.equal(bridge.snapshot().locationName, 'San Francisco, CA');
  assert.match(requests[0], /37\.7000,-122\.4000/);
  bridge.stop(); assert.equal(timers.size, 0);
  permission = false; await bridge.refreshNow(); assert.equal(bridge.snapshot().phase, 'permission-required');
});

test('closing Weather during permission prompt cannot restart polling', async () => {
  let granted, options, starts = 0, stops = 0;
  const api = loader({}, {
    '../../native/location-permissions': { hasLocationPermission: () => false, ensureLocationPermission: () => new Promise(resolve => { granted = resolve; }) },
    '../../native/weather': { weatherBridge: { start() { starts++; }, stop() { stops++; }, onStateChange: () => () => {}, snapshot() {} } },
    './weather': { WeatherLayer: class {} },
    './weather-settings': {},
    '../../ui/dashboard-settings': { toggleSettingMenuItem: () => ({}), onAnySettingChanged: () => () => {} },
    '../../ui/dashboard/settings-panel': { openSettingsSubMenu() {} },
    '../../ui/shell/in-process-window': { YieldAtRootLayer: class {}, createInProcessWindow: opts => { options = opts; return { requestRender() {} }; } },
  })('app/apps/weather/weather-app.ts');
  api.createWeatherAppWindow({ onClosed() {} }); options.onClosed(); granted(true); await flush();
  assert.equal(starts, 0); assert.equal(stops, 1);
});
