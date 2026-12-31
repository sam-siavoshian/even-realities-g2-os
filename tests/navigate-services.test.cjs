const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const { point, mapsRoute, CITY } = require('./helpers/navigate-tracks.cjs');

const APP = 'app/apps/navigate/';

test('iOS asks Apple Maps over the bridge, matching answers to questions', async () => {
  const sent = []; const timers = [];
  const global = { postMessage: (message) => sent.push(message.request) };
  const load = loader({ global, JSON, Math, setTimeout: (fn) => timers.push(fn), clearTimeout() {} });
  const maps = load(APP + 'maps-service.ios.ts');
  const { receiveMapsAnswer } = load(APP + 'maps-bridge.ts');
  const routes = maps.findRoutes([-122.4, 37.77], [-122.5, 37.7], 'bike');
  const seconds = maps.transitSeconds([-122.4, 37.77], [-122.5, 37.7]);
  const nothing = maps.searchPlaces('zzz', [-122.4, 37.77]);
  const silent = maps.roadSeconds([0, 0], [1, 1], 'drive');
  assert.equal(JSON.stringify(sent.map(({ query }) => [query.kind, query.mode])), '[["routes","bike"],["travel-time","transit"],["search",null],["travel-time","drive"]]');
  assert.equal(JSON.stringify(sent[0].query.from), '{"latitude":37.77,"longitude":-122.4}');
  receiveMapsAnswer(sent[1].id, '{"seconds":1800}'); receiveMapsAnswer(sent[2].id, '{"error":"not-found"}');
  receiveMapsAnswer(sent[0].id, JSON.stringify({ routes: [mapsRoute(CITY)] })); receiveMapsAnswer(999, '{}');
  assert.equal((await routes)[0].maneuvers.length, 3); assert.equal(await seconds, 1800); assert.equal((await nothing).length, 0);
  timers.at(-1)(); await assert.rejects(silent, (error) => error.code === 'offline');
  assert.equal(maps.mapsProblem(), null);
});

test('Mapbox routes come out the same shape, without roads that only change their name', () => {
  const { fromMapbox } = loader({ Math }, { '../../native/mapbox': {} })(APP + 'maps-service.ts');
  const step = (corner, maneuverType, maneuverModifier, name, exit = null) => ({ location: point(corner), maneuverType, maneuverModifier, name, exit, instruction: '' });
  const route = fromMapbox({ distanceMeters: 900, durationSec: 300, coordinates: [[0, 0], [0, 500], [400, 500]].map(point), steps: [
    step([0, 0], 'depart', '', 'A St'), step([0, 200], 'new name', 'straight', 'B St'), step([0, 300], 'roundabout', 'right', 'C St', 2),
    step([0, 500], 'turn', 'slight right', 'D St'), step([400, 500], 'arrive', '', '')] });
  assert.equal(JSON.stringify(route.maneuvers.map((m) => [m.turn, m.street, m.exit, Math.round(m.atMeters / 10) * 10])),
    '[["roundabout","C St",2,300],["slight-right","D St",null,500],["arrive","",null,900]]');
});

test('distances and times follow the settings and stay short', () => {
  let unit = 'miles';
  const { formatDistance, formatDuration, minutesUntil } = loader({ Math, String }, {
    '../../ui/dashboard-settings': { distanceUnitSetting: { get: () => unit } }, '../../ui/clock-format': {} })(APP + 'format.ts');
  assert.equal([9, 100, 290, 320, 2000, 30_000].map(formatDistance).join(), '30 ft,350 ft,950 ft,0.2 mi,1.2 mi,19 mi');
  unit = 'kilometers';
  assert.equal([9, 120, 940, 990, 12_400].map(formatDistance).join(), '10 m,120 m,950 m,1.0 km,12 km');
  assert.equal([5, 1500, 3600, 5400].map(formatDuration).join(), '1 min,25 min,1 h,1 h 30');
  assert.equal(minutesUntil(119_000, 0), 1); assert.equal(minutesUntil(0, 5), 0);
});

/** Meters from a point to the nearest part of a line. */
const offLine = (line, at) => {
  const { snapToLine, cumulativeMeters } = loader({ Math })(APP + 'geo.ts');
  return snapToLine(line, cumulativeMeters(line), at).crossTrackMeters;
};

test('the street map keeps up with the wearer and draws the route on its road', async () => {
  let nowMs = 100_000; const asked = [];
  const { StreetMap } = loader({ Math, Date: { now: () => nowMs }, Uint32Array }, {
    '../../graphics/image': {}, '../../native/mapbox': { isMapboxConfigured: () => true,
      fetchStaticMapGray: async (options) => { asked.push(options); return { width: options.width, height: options.height, pixels: new Uint8Array(4) }; } },
  })(APP + 'street-map.ts');
  const map = new StreetMap(() => {});
  // 60 km of winding road, a point every 20 m.
  const winding = Array.from({ length: 3001 }, (_, i) => point([150 * Math.sin(i / 12), i * 20]));
  const show = async (north) => {
    map.show({ center: point([150 * Math.sin(north / 240), north]), bearingDeg: 0, mode: 'drive', zoom: 0, width: 476, height: 164, path: winding });
    await new Promise((resolve) => setImmediate(resolve));
  };
  await show(30_000); assert.equal(asked.length, 1);
  const { routePath } = asked[0];
  assert.ok(routePath.length <= 200, `${routePath.length} points`);
  for (let i = 1440; i <= 1560; i++) assert.ok(offLine(routePath, winding[i]) < 8, `point ${i}: ${offLine(routePath, winding[i])} m`);
  await show(30_050); assert.equal(asked.length, 1, 'not for every step');
  nowMs += 5_001; await show(30_050); assert.equal(asked.length, 2, 'moved, and five seconds old');
  nowMs += 60_000; await show(30_055); assert.equal(asked.length, 2, 'standing still costs nothing');
});
