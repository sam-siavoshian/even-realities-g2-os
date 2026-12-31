const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');
const { point, mapsRoute, CITY, track } = require('./helpers/navigate-tracks.cjs');

const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };
const WINDOW = 'navigate:main';
const END = CITY.at(-1).at(-1);

/** The real worker with the phone's sensors and the map services stood in for. */
async function app({ settings = {}, configured = true, planTransit = null } = {}) {
  const posts = [];
  const gps = { starts: [], stops: 0, activities: [], efforts: [] };
  const compass = { on: false };
  const asked = [];
  const routedFrom = [];
  /** Sizes of the frames sent to the glasses. */
  const frames = [];
  const globals = { postMessage: (message) => posts.push(message) };
  const [longitude, latitude] = point(END);
  const maps = {
    mapsProblem: () => (configured ? null : new errors.NavigateError('needs-token')),
    searchPlaces: async (query) => { asked.push(query); return [{ name: 'Museum', address: '1 Pine St', longitude, latitude, distanceMeters: 1200 }]; },
    findRoutes: async (from, _to, mode) => routedFrom.push(from) && parse.parseRoutes(JSON.stringify({ routes: [mapsRoute(CITY, { seconds: { walk: 900, bike: 400, drive: 300 }[mode] })] }), mode),
    transitSeconds: async () => 700, roadSeconds: async () => 300,
  };
  // Everything here happens at the time of this clock; each fix comes some seconds after the one before.
  const realNow = Date.now; let nowMs = realNow();
  Date.now = () => nowMs;
  const settingsPage = { opened: 0 }; let tellAccess = () => {}; let followZone = 0;
  const env = shellEnv({ settings, globals, native: {
    'native/time-zone': { followTimeZone: () => { followZone++; } },
    'native/active-display': { getActiveDisplay: () => ({ submitSurfaceFrame: (_pixels, _surface, _x, _y, width, height) => { frames.push([width, height]); } }) },
    'apps/navigate/maps-service': maps,
    'apps/navigate/navigation-sensors': {
      COMPASS_CHANGED: 1, addCompassListener: () => () => {}, setCompassEnabled: (on) => { compass.on = on; }, magneticDeclinationDegrees: () => 0, handleNavigationSensorEvent() {},
      watchLocationAccess: (listener) => { tellAccess = listener; }, openLocationSettings: () => { settingsPage.opened++; },
      LocationTracker: class { constructor(callbacks) { gps.callbacks = callbacks; } start(_ms, activity) { gps.starts.push(activity); } stop() { gps.stops++; } setActivity(activity, effort) { gps.activities.push(activity); gps.efforts.push(effort); } },
    },
    'native/mapbox': { MAPBOX_TOKEN_SETTING_KEY: 'maps.mapboxApiKey', isMapboxConfigured: () => false },
  } });
  const parse = env.load('apps/navigate/mapkit-parse');
  const errors = env.load('apps/navigate/navigate-error');
  const transit = env.load('apps/navigate/transit');
  transit.fetchRide = async () => null;
  if (planTransit) transit.planTransit = planTransit;
  env.load('apps/navigate/navigate-app.worker');
  const send = async (message) => { globals.onmessage({ data: message }); await flush(); };
  const viewport = env.load('ui/shell/geometry').appViewport('min', 'navigate');
  await send({ type: 'open-window', windowId: WINDOW, surfaceId: 's', title: 'Navigate', viewport });
  await send({ type: 'foreground', windowId: WINDOW, foreground: true, focused: true });
  let call = 0;
  const h = {
    env, posts, gps, compass, maps, asked, routedFrom, frames, errors, transit, send, settingsPage, zoneFollowers: () => followZone,
    pass: (ms) => { nowMs += ms; },
    access: async (access) => { tellAccess(access); await flush(); },
    say: (text) => send({ type: 'text-input', windowId: WINDOW, text }),
    press: async (...types) => { for (const type of types) await send({ type: 'input', windowId: WINDOW, event: { type }, frameId: 1, focused: true }); },
    tool: async (name, args = {}) => {
      const callId = String(++call);
      await send({ type: 'tool-call', callId, windowId: WINDOW, name, args });
      return posts.find((message) => message.type === 'tool-result' && message.callId === callId)?.result;
    },
    fix: async (fix, afterMs = 10_000) => { nowMs += afterMs; gps.callbacks.onLocation({ ...fix, timestampMs: nowMs }); await flush(); },
    /** Answered later than the call: see `result`. */
    ask: (name, args) => send({ type: 'tool-call', callId: 'late', windowId: WINDOW, name, args }),
    result: () => posts.find((message) => message.type === 'tool-result' && message.callId === 'late')?.result,
    of: (type) => posts.filter((message) => message.type === type),
    status: async () => (await h.tool('route_status')).content,
    close: async () => { await send({ type: 'close-window', windowId: WINDOW }); Date.now = realNow; },
  };
  return h;
}
const START = track([[0, 0], [0, 2]], 1.4)[0];
const near = (meters, speed) => track([[0, 500 - meters], [0, 500]], speed)[0];

test('a spoken place leads through the ways there to guidance, and is remembered', async (t) => {
  const h = await app(); t.after(h.close);
  await h.say('museum');
  assert.deepEqual(h.gps.starts, ['walk']); assert.equal(h.asked.length, 0, 'nothing is asked before the position is known');
  await h.fix(START);
  assert.deepEqual(h.asked, ['museum']);
  await h.press('click'); // the best way: 300 s by car plus parking loses to a bike
  assert.match(await h.status(), /^Next: Turn right, Oak St, in .* left/);
  assert.equal(h.gps.activities.at(-1), 'bike');
  const recent = h.env.load('apps/navigate/destinations').loadRecentDestinations();
  assert.equal(recent[0].name, 'Museum');
  assert.ok(h.of('set-tray-icon').at(-1).icon.pixels.some(Boolean));
});

test('back leaves the route running; ending it takes picking End', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  await h.press('double-click');
  assert.equal(h.of('yield-focus').length, 1); assert.doesNotMatch(await h.status(), /not active/); assert.equal(h.gps.stops, 0);
  await h.press('click', 'double-click'); assert.equal(h.of('yield-focus').length, 1, 'back out of the menu first');
  await h.press('click', 'scroll-down', 'scroll-down', 'scroll-down', 'click');
  assert.match(await h.status(), /not active/); assert.equal(h.gps.stops, 1); assert.equal(h.of('set-tray-icon').at(-1).icon, null);
});

test('a dark display wakes for a turn, once per warning, and a lit one is left alone', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'driving' });
  await h.fix(near(450, 13)); assert.equal(h.of('wake-window').length, 0);
  await h.send({ type: 'screen', on: false });
  await h.fix(near(300, 13)); await h.fix(near(290, 13)); assert.equal(h.of('wake-window').length, 1);
  await h.fix(near(60, 13)); assert.equal(h.of('wake-window').length, 2);
  await h.send({ type: 'screen', on: true }); await h.fix(track([[380, 500], [400, 500]], 13)[0]); assert.equal(h.of('wake-window').length, 2);
});

test('the display is held near a turn and over a walking map, not over a driving map', async (t) => {
  const holds = (h) => h.of('set-keeps-screen-on').at(-1)?.on ?? false;
  const walk = await app(); t.after(walk.close);
  await walk.fix(START); await walk.tool('start_route', { query: 'museum', profile: 'walking' });
  assert.equal(holds(walk), true, 'the first instruction is read'); await walk.fix(START); assert.equal(holds(walk), false);
  await walk.press('scroll-up'); assert.equal(holds(walk), true); assert.equal(walk.compass.on, true);
  await walk.press('double-click'); assert.equal(holds(walk), false); assert.equal(walk.compass.on, false);
  await walk.fix(near(20, 1.4), 340_000); assert.equal(holds(walk), true);

  const drive = await app(); t.after(drive.close);
  await drive.fix(START); await drive.tool('start_route', { query: 'museum', profile: 'driving' });
  await drive.fix(near(480, 13)); await drive.press('scroll-up'); assert.equal(holds(drive), false);
  await drive.fix(near(200, 13)); assert.equal(holds(drive), true);
  await drive.tool('stop_route'); assert.equal(holds(drive), false);
});

test('arrival stops GPS, and one press clears it', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  for (const fix of track([[0, 400], [0, 500], [400, 500], END], 12)) await h.fix({ ...fix, speedMps: 1.4 });
  assert.match(await h.status(), /Arrived at Museum/); assert.equal(h.gps.stops, 1);
  await h.press('click'); assert.match(await h.status(), /not active/);
});

test('leaving the route finds a new one from where the wearer is', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  const { length } = h.routedFrom;
  const astray = track([[-200, 0], [-400, 0]], 1.4);
  for (const fix of astray.slice(0, 12)) await h.fix(fix, 1000);
  assert.equal(h.routedFrom.length, length + 1, 'asked again, once');
  assert.ok(Math.abs(h.routedFrom.at(-1)[0] - astray[8].longitude) < 5e-5);
});

test('no network, nothing found and location off are said, and a press tries again', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START);
  const { searchPlaces } = h.maps; let tries = 0;
  h.maps.searchPlaces = async () => { tries++; throw new h.errors.NavigateError('offline'); };
  assert.deepEqual({ ...await h.tool('start_route', { query: 'museum' }) }, { ok: false, error: 'No connection' });
  await h.say('museum'); await h.press('click'); assert.equal(tries, 3);
  h.maps.searchPlaces = async () => []; assert.equal((await h.tool('start_route', { query: 'x' })).error, 'Not found');
  h.maps.searchPlaces = searchPlaces; await h.press('click'); await h.press('click'); assert.match(await h.status(), /Next:/);

  const off = await app(); t.after(off.close);
  const answer = off.tool('start_route', { query: 'museum' }); await flush(); off.gps.callbacks.onError('denied', 'denied');
  await answer; await flush(); assert.equal(off.of('tool-result').at(-1).result.error, 'Location is off');
});

test('location refused during a trip waits for the wearer instead of asking over and over', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  const { length } = h.gps.starts;
  h.gps.callbacks.onError('denied', 'denied'); await h.send({ type: 'render', windowId: WINDOW, focused: true });
  assert.equal(h.gps.starts.length, length);
  await h.press('click'); assert.equal(h.gps.starts.length, length + 1);
});

test('going back while something loads drops it', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START);
  let answer; h.maps.searchPlaces = () => new Promise((resolve) => { answer = resolve; });
  await h.say('museum'); await h.press('double-click'); answer([]); await flush();
  await h.press('double-click'); assert.equal(h.of('yield-focus').length, 1, 'home again, no late error page');
});

test('public transport is only looked up when it is opened', async (t) => {
  const h = await app(); t.after(h.close);
  let plans = 0; h.transit.planTransit = async () => { plans++; throw new h.errors.NavigateError('no-transit'); };
  await h.fix(START); await h.say('museum'); assert.equal(plans, 0);
  assert.equal((await h.tool('start_route', { query: 'museum', profile: 'transit' })).error, 'No bus or train'); assert.equal(plans, 1);
});

test('home is a name to go to, in either language', async (t) => {
  const h = await app({ settings: { 'navigate.homeAddress': '5 Elm St' } }); t.after(h.close);
  await h.fix(START); await h.say('خونه'); assert.deepEqual(h.asked, ['5 Elm St']);
  await h.tool('start_route', { query: 'Home' }); assert.deepEqual(h.asked, ['5 Elm St', '5 Elm St']);
  assert.equal(h.env.load('apps/navigate/destinations').loadRecentDestinations().length, 0);
});

/** Time only passes by `later`. */
async function waiting(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = await app(); t.after(h.close);
  return Object.assign(h, { later: async (seconds) => { h.pass(seconds * 1000); t.mock.timers.tick(seconds * 1000); await flush(); } });
}

test('a slow first fix keeps GPS on, and the route still starts by itself', async (t) => {
  const h = await waiting(t);
  await h.ask('start_route', { query: 'museum', profile: 'walking' });
  await h.later(9); assert.equal(h.result(), undefined);
  await h.later(1); assert.equal(h.result().ok, true); assert.match(h.result().content, /still finding its location/);
  await h.later(60); assert.equal(h.gps.stops, 0);
  await h.fix(START); assert.match(await h.status(), /^Next: Turn right/);
});

test('without a fix it gives up after two minutes, turns GPS off, and can be asked again', async (t) => {
  const h = await waiting(t);
  await h.say('museum');
  await h.later(119); assert.equal(h.gps.stops, 0);
  await h.later(1); assert.equal(h.gps.stops, 1); assert.equal(h.asked.length, 0);
  await h.press('click'); assert.equal(h.gps.starts.length, 2);
  await h.fix(START); assert.deepEqual(h.asked, ['museum']);
});

test('calling a start off while the phone is locating turns GPS off, and a late fix starts nothing', async (t) => {
  const h = await waiting(t);
  await h.ask('start_route', { query: 'museum', profile: 'walking' }); await h.later(10);
  await h.press('double-click'); assert.equal(h.gps.stops, 1);
  await h.fix(START); assert.match(await h.status(), /not active/);
  await h.later(120);
  void h.ask('start_route', { query: 'museum' }); await flush();
  assert.equal((await h.tool('stop_route')).content, 'Navigation stopped.'); assert.equal(h.gps.stops, 2);
  await h.fix(START); assert.match(await h.status(), /not active/);
});

test('a position from cell towers starts the route, but only GPS moves along it', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix({ ...START, accuracyMeters: 800 }); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  const before = await h.status(); assert.match(before, /^Next:/);
  await h.fix({ ...near(200, 1.4), accuracyMeters: 800 }); assert.equal(await h.status(), before);
  await h.fix(near(200, 1.4)); assert.notEqual(await h.status(), before);
});

test('without a map service it says what is missing', async (t) => {
  const h = await app({ configured: false }); t.after(h.close);
  await h.fix(START); assert.equal((await h.tool('start_route', { query: 'museum' })).error, 'Mapbox token missing');
});

test('closing the window ends everything it held', async () => {
  const h = await app();
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' }); await h.press('scroll-up');
  await h.close();
  assert.equal(h.gps.stops, 1); assert.equal(h.compass.on, false); assert.equal(h.of('set-tray-icon').at(-1).icon, null);
});

test('a new window size is painted at once, with the route and an open menu kept', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'walking' });
  const { appViewport } = h.env.load('ui/shell/geometry');
  const small = appViewport('min', 'navigate');
  const size = { ...small, width: small.width - 40, height: small.height - 30 };
  const before = await h.status();
  await h.press('click');
  await h.send({ type: 'resize-window', windowId: WINDOW, viewport: size });
  assert.deepEqual(h.frames.at(-1), [size.width, size.height]);
  const { length } = h.frames;
  await h.send({ type: 'resize-window', windowId: WINDOW, viewport: { ...size } }); assert.equal(h.frames.length, length, 'the same size again is no change');
  assert.equal(await h.status(), before);
  await h.press('double-click'); assert.equal(h.of('yield-focus').length, 0, 'the menu was still open');
});

test('a lookup that fails is logged without where the wearer is or wants to go', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const h = await app(); t.after(h.close);
  h.maps.searchPlaces = async () => { throw new Error('Mapbox search failed (HTTP 422: "Museum" near 37.77,-122.41).'); };
  await h.say('museum'); await h.fix(START);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments.join()), ['navigate lookup failed: Error, HTTP 422']);
});

const isDark = (h) => h.of('sleep-window').length;
const drive = async (t, options) => {
  const h = await app(options); t.after(h.close);
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'driving' });
  return h;
};
/** A long straight road before the first turn. */
const LONG = [['', [0, 0], [0, 0]], ['Take exit 12 onto Hill Rd', [0, 0], [0, 16_000]], ['The destination is on your left', [0, 16_000], [300, 16_300]]];
const longDrive = async (t, options) => {
  const h = await app(options); t.after(h.close);
  const parse = h.env.load('apps/navigate/mapkit-parse');
  h.maps.findRoutes = async () => parse.parseRoutes(JSON.stringify({ routes: [mapsRoute(LONG)] }), 'drive');
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'driving' });
  return h;
};
const onLong = (meters) => track([[0, meters], [0, meters + 40]], 30)[0];

test('the display belongs to the directions during a trip, and is given back after it', async (t) => {
  const h = await drive(t);
  assert.deepEqual(h.of('set-immersive').map((message) => message.on), [true]);
  assert.deepEqual(h.of('publish-state').map((message) => [message.key, message.state]), [['navigate.trip', WINDOW]]);
  await h.tool('stop_route');
  assert.equal(h.of('set-immersive').at(-1).on, false); assert.equal(h.of('publish-state').at(-1).state, null);
  assert.equal(h.zoneFollowers(), 1, 'arrival times follow the time zone');
});

test('with ten miles to go it goes dark once the instruction is read, and is back in time for the exit', async (t) => {
  const h = await longDrive(t);
  await h.fix(onLong(30), 1000); assert.equal(isDark(h), 0, 'being read');
  await h.fix(onLong(330)); assert.equal(isDark(h), 1);
  await h.send({ type: 'screen', on: false });
  for (let meters = 630; meters < 14_300; meters += 300) await h.fix(onLong(meters));
  assert.equal(h.of('wake-window').length, 0, 'nothing on the way'); assert.ok(h.gps.efforts.includes('relaxed'));
  await h.fix(onLong(14_600)); assert.deepEqual(h.of('wake-window').map((message) => message.passing), [true]);
  assert.equal(h.gps.efforts.at(-1), 'precise');
  await h.send({ type: 'screen', on: true });
  for (const meters of [14_900, 15_200, 15_500, 15_800]) await h.fix(onLong(meters));
  assert.equal(isDark(h), 1, 'never dark with the exit near'); assert.equal(h.of('set-keeps-screen-on').at(-1).on, true);
});

test('a look at the dark display shows the directions for a moment, even on another page', async (t) => {
  const h = await longDrive(t); await h.fix(onLong(330));
  await h.press('scroll-down'); await h.send({ type: 'screen', on: false }); await h.send({ type: 'screen', on: true });
  await h.fix(onLong(360), 1000); assert.equal(isDark(h), 1);
  await h.press('double-click'); assert.equal(h.of('yield-focus').length, 1, 'the directions are the first page again');
  h.pass(20_000); await h.fix(onLong(990)); assert.equal(isDark(h), 2);
});

test('it does not darken what the wearer is using, nor another app', async (t) => {
  const h = await longDrive(t); await h.fix(onLong(330)); const before = isDark(h);
  await h.send({ type: 'screen', on: false }); await h.send({ type: 'screen', on: true });
  await h.send({ type: 'foreground', windowId: WINDOW, foreground: false, focused: false });
  await h.fix(onLong(630)); await h.fix(onLong(930)); assert.equal(isDark(h), before, 'another app is in front');
  await h.send({ type: 'foreground', windowId: WINDOW, foreground: true, focused: true });
  await h.press('short-then-long-press'); await h.fix(onLong(1230)); assert.equal(isDark(h), before, 'the menu is open');
});

test('"Keep directions on" holds the display all the way', async (t) => {
  const h = await longDrive(t, { settings: { 'navigate.keepOn': true } });
  for (const meters of [330, 630, 930]) await h.fix(onLong(meters));
  assert.equal(isDark(h), 0); assert.equal(h.of('set-keeps-screen-on').at(-1).on, true);
});

test('a dark display also comes back off the route, on arrival and when GPS is lost', async (t) => {
  const wakes = (h) => h.of('wake-window').length;
  const astray = await longDrive(t); await astray.fix(onLong(330)); await astray.send({ type: 'screen', on: false });
  for (const fix of track([[0, 700], [900, 700]], 13).slice(0, 12)) await astray.fix(fix, 1000);
  assert.ok(wakes(astray) >= 1, 'off the route');

  const there = await drive(t); await there.fix(near(300, 13)); await there.send({ type: 'screen', on: false });
  await there.fix(track([[400, 790], [400, 800]], 3)[0], 60_000); await there.fix(track([[400, 799], [400, 800]], 0.5)[0], 1000);
  assert.ok(wakes(there) >= 1, 'there');

  const lost = await longDrive(t); await lost.fix(onLong(330)); await lost.send({ type: 'screen', on: false });
  lost.pass(16_000); await new Promise((resolve) => setTimeout(resolve, 1100)); assert.equal(wakes(lost), 1, 'no GPS');
});

test('what Settings lack is one quiet row, never a question; the way goes on when it is there', async (t) => {
  const h = await app(); t.after(h.close);
  const reach = async () => { for (let i = 0; i < 9; i++) await h.press('scroll-down'); await h.press('click'); };
  await h.access('in-use'); assert.equal(h.settingsPage.opened, 0, 'nothing is asked');
  await reach(); assert.equal(h.settingsPage.opened, 1);
  await h.access('always'); await h.press('double-click'); assert.equal(h.of('yield-focus').length, 1, 'back home by itself');

  await h.say('museum'); await h.access('denied'); h.gps.callbacks.onError('off', 'denied'); await flush();
  const { length } = h.gps.starts; await h.access('always'); assert.equal(h.gps.starts.length, length + 1, 'looked up again without a press');
  await h.fix(START); assert.deepEqual(h.asked, ['museum']);
});

test('a saved address is the one led to, however near its namesake', async (t) => {
  const h = await app({ settings: { 'navigate.homeAddress': '200 Spring St, Los Angeles' } }); t.after(h.close);
  await h.fix(START);
  h.maps.searchPlaces = async () => [
    { name: '200 Spring St', address: 'Los Angeles', longitude: -118.243, latitude: 34.054, distanceMeters: 559_000 },
    { name: '200 Spring St', address: 'San Francisco', longitude: -122.401, latitude: 37.771, distanceMeters: 900 }];
  const { findRoutes } = h.maps; const to = [];
  h.maps.findRoutes = (from, destination, mode) => { to.push(destination); return findRoutes(from, destination, mode); };
  await h.tool('start_route', { query: 'home' }); assert.equal(JSON.stringify(to), '[[-118.243,34.054]]');
});

test('stopping while a route is looked up calls it off', async (t) => {
  const h = await app(); t.after(h.close);
  await h.fix(START);
  for (const step of ['searchPlaces', 'findRoutes']) {
    const real = h.maps[step]; let answer;
    h.maps[step] = (...args) => new Promise((resolve) => { answer = () => resolve(real(...args)); });
    await h.send({ type: 'tool-call', callId: `late ${step}`, windowId: WINDOW, name: 'start_route', args: { query: 'museum', profile: 'walking' } });
    assert.equal((await h.tool('stop_route')).content, 'Navigation stopped.', step);
    answer(); await flush(); assert.match(await h.status(), /not active/, step);
    assert.equal((await h.tool('stop_route')).content, 'Navigation was not active.', step);
    h.maps[step] = real;
  }
  assert.equal((await h.tool('start_route', { query: 'museum', profile: 'walking' })).ok, true);
});

test('a transit trip nobody follows stops looking, until the wearer asks for another', async (t) => {
  let plans = 0; let gone;
  const h = await app({ planTransit: async () => { if (plans++) throw new h.errors.NavigateError('no-transit'); return [gone]; } }); t.after(h.close);
  const departMs = Date.now() + 60_000; const arriveMs = departMs + 1_800_000;
  const stop = (name, meters) => ({ name, stopId: name, point: point([0, meters]), arriveMs });
  gone = { departMs, arriveMs, changes: 0, walkMeters: 0, legs: [{
    kind: 'ride', vehicle: 'bus', line: '38', headsign: '', tripId: 't', fromName: 'First', fromStopId: 'First', from: point([0, 0]), track: '',
    stops: [stop('Fifth', 2000)], stopMeters: [2000], coordinates: [point([0, 0]), point([0, 2000])],
    departMs, plannedDepartMs: departMs, arriveMs, live: false }] };
  await h.fix(START); await h.tool('start_route', { query: 'museum', profile: 'transit' });
  assert.match(await h.status(), /^Waiting for bus 38/);
  for (let minute = 0; minute < 120; minute++) await h.fix({ ...START, speedMps: 0 }, 60_000);
  assert.equal(plans, 7, 'the first, and six more'); assert.match(await h.status(), /Click to look again/);
  await h.press('click', 'click'); assert.equal(plans, 8);
});
