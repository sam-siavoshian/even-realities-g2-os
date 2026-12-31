/** Made-up drives and walks replayed at a tenth of a second: how far off the distance on show is, and when turns are told. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const { point, mapsRoute, CITY, wobble } = require('./helpers/navigate-tracks.cjs');

const load = loader({ JSON, Math });
const APP = 'app/apps/navigate/';
const { parseRoutes } = load(APP + 'mapkit-parse.ts');
const { RoadTrip } = load(APP + 'road-trip.ts');

const STEP_MS = 100;
/** From the moment of a fix until the app has it. */
const LATENCY_MS = 400;
const CITY_CORNERS = [[0, 0], [0, 500], [400, 500], [400, 800]];
const TEN_MILES = 16_093;
const MOTORWAY = [['', [0, 0], [0, 0]], ['Take exit 12 onto Hill Rd', [0, 0], [0, TEN_MILES]], ['Turn left onto Oak St', [0, TEN_MILES], [300, TEN_MILES + 300]], ['Arrive', [300, TEN_MILES + 300], [0, TEN_MILES + 600]]];

/** GPS is wrong the same way for a while. */
function gpsError(sigma, seed) {
  const next = wobble(1, seed); let error = [0, 0];
  return () => { const [a, b] = next(); error = [error[0] * 0.85 + a * sigma * 0.9, error[1] * 0.85 + b * sigma * 0.9]; return error; };
}
/** Where the wearer really is, slowing down for each corner. */
function motion(corners, cruise, cornerSpeed, accel) {
  const along = [0]; corners.slice(1).forEach((to, i) => along.push(along[i] + Math.hypot(to[0] - corners[i][0], to[1] - corners[i][1])));
  const total = along.at(-1), out = [];
  for (let meters = 0, speed = cruise; meters < total;) {
    const corner = along.slice(1, -1).find((at) => at > meters + 0.01);
    speed = Math.min(cruise, speed + accel * STEP_MS / 1000, corner === undefined ? cruise : Math.sqrt(cornerSpeed ** 2 + 2 * accel * (corner - meters)));
    meters += speed * STEP_MS / 1000;
    const found = along.findIndex((at) => at >= meters), k = found < 1 ? along.length - 1 : found;
    const [from, to] = [corners[k - 1], corners[k]], share = Math.min(1, (meters - along[k - 1]) / (along[k] - along[k - 1]));
    out.push({ meters, speed, at: [from[0] + share * (to[0] - from[0]), from[1] + share * (to[1] - from[1])], bearing: (Math.atan2(to[0] - from[0], to[1] - from[1]) * 180 / Math.PI + 360) % 360 });
  }
  return out;
}
function replay({ steps = CITY, corners = CITY_CORNERS, mode, cruise, cornerSpeed = cruise, accel = 2, sigma = 4, silence = null, spikes = false, seed = 1 }) {
  const [route] = parseRoutes(JSON.stringify({ routes: [mapsRoute(steps)] }), mode);
  const turns = route.maneuvers.map((maneuver) => maneuver.atMeters), truth = motion(corners, cruise, cornerSpeed, accel);
  const reachedMs = turns.map((at) => truth.findIndex((now) => now.meters >= at) * STEP_MS);
  const error = gpsError(sigma, seed * 77), alerts = [], errors = [], calm = [], efforts = [], pending = [];
  let nowMs = 0, nextFix = 0, nextTick = 0, fixes = 0, offRouteMs = null, longestStill = 0, shown = null, shownMs = 0;
  const [longitude, latitude] = point(corners.at(-1));
  const trip = new RoadTrip({ name: 'Museum', address: '', longitude, latitude, distanceMeters: null }, mode, route, {
    now: () => nowMs, changed() {}, roadSeconds: async () => 60, findRoutes: () => new Promise(() => {}),
    alert: () => { if (trip.guidance().kind === 'turn') alerts.push(nowMs); },
  });
  truth.forEach((now, i) => {
    nowMs = i * STEP_MS;
    if (nowMs >= nextFix) {
      nextFix += 1000;
      const [east, north] = error(), isSpike = spikes && fixes++ % 17 === 9, isSilent = silence && nowMs >= silence[0] && nowMs < silence[1];
      const [lon, lat] = point([now.at[0] + east + (isSpike ? 140 : 0), now.at[1] + north - (isSpike ? 90 : 0)]);
      if (!isSilent) pending.push({ longitude: lon, latitude: lat, accuracyMeters: Math.max(4, sigma * 1.3), speedMps: now.speed, bearingDeg: now.bearing, timestampMs: nowMs });
    }
    while (pending[0] && pending[0].timestampMs + LATENCY_MS <= nowMs) trip.onFix(pending.shift());
    if (nowMs >= nextTick) { trip.tick(); nextTick = nowMs + trip.tickMs; }
    const guidance = trip.guidance(), next = turns.find((at) => at > now.meters);
    if (guidance.kind === 'message') offRouteMs ??= nowMs;
    if (guidance.kind !== 'turn' || next === undefined || nowMs < 3000) return;
    calm.push([next - now.meters, trip.isCalm()]); efforts.push([next - now.meters, trip.effort]);
    // Around a corner either turn is right to show.
    if (!(silence && nowMs >= silence[0] && nowMs < silence[1] + 2000)) errors.push(Math.min(...turns.map((at) => Math.abs(guidance.meters + now.meters - at))));
    // At the corner itself it says "Now".
    if (guidance.meters !== shown || guidance.meters < 8) { shown = guidance.meters; shownMs = nowMs; }
    longestStill = Math.max(longestStill, nowMs - shownMs);
  });
  errors.sort((a, b) => a - b);
  const leads = turns.map((_at, k) => alerts.filter((at) => at < reachedMs[k] && at >= (reachedMs[k - 1] ?? -1)).map((at) => (reachedMs[k] - at) / 1000));
  return { median: errors[Math.floor(errors.length / 2)], p95: errors[Math.floor(errors.length * 0.95)], leads, offRouteMs, longestStill, calm, efforts };
}
const SEEDS = [1, 2, 3, 4];

for (const [name, ride, median, p95] of [
  ['a drive through town', { mode: 'drive', cruise: 13, cornerSpeed: 4 }, 4, 10],
  ['a drive with 25 s of tunnel', { mode: 'drive', cruise: 13, cornerSpeed: 5, silence: [8_000, 33_000] }, 4, 10],
  ['a drive with poor GPS that jumps', { mode: 'drive', cruise: 13, cornerSpeed: 4, sigma: 10, spikes: true }, 8, 20],
  ['a walk', { mode: 'walk', cruise: 1.4, cornerSpeed: 1.2, accel: 1, sigma: 5 }, 4, 10],
  ['a walk with poor GPS', { mode: 'walk', cruise: 1.4, cornerSpeed: 1.2, accel: 1, sigma: 12 }, 8, 18],
]) test(`${name}: the distance is right, never off route, and every turn is told in time`, () => {
  for (const seed of SEEDS) {
    const seen = replay({ ...ride, seed });
    assert.ok(seen.median <= median && seen.p95 <= p95, `seed ${seed}: off by ${seen.median.toFixed(1)} m, ${seen.p95.toFixed(1)} m at worst`);
    assert.equal(seen.offRouteMs, null, `seed ${seed}`);
    for (const lead of seen.leads.slice(0, 2)) {
      assert.ok(Math.max(...lead) >= 12, `seed ${seed}: told ${lead} s before`);
      assert.ok(lead.some((seconds) => seconds > 2 && seconds < 15), `seed ${seed}: and again at the corner, ${lead}`);
    }
  }
});

test('by car the distance keeps counting down, also when GPS pulls it back a little', () => {
  for (const seed of SEEDS) {
    const { longestStill } = replay({ mode: 'drive', cruise: 13, cornerSpeed: 4, seed }); assert.ok(longestStill <= 1000, `seed ${seed}: ${longestStill} ms`);
  }
});

test('ten miles of motorway: calm and saving power, back in full well before the exit', () => {
  const seen = replay({ steps: MOTORWAY, corners: [[0, 0], [0, TEN_MILES], [300, TEN_MILES + 300], [0, TEN_MILES + 600]], mode: 'drive', cruise: 30, cornerSpeed: 14, accel: 1.5 });
  const toExit = (list) => list.slice(0, list.findIndex(([left], i) => i > 0 && left > list[i - 1][0]));
  const [calm, efforts] = [toExit(seen.calm), toExit(seen.efforts)];
  assert.ok(calm.filter(([left]) => left > 3000).every(([, isCalm]) => isCalm), 'dark all the way');
  assert.ok(calm.filter(([left]) => left < 1400).every(([, isCalm]) => !isCalm), 'not near the exit');
  assert.ok(efforts.some(([, effort]) => effort === 'relaxed'));
  assert.ok(efforts.filter(([left]) => left < 3000).every(([, effort]) => effort === 'precise'));
  assert.equal(seen.leads[0].length, 2, 'told twice, not on the way'); assert.ok(seen.leads[0][0] >= 40 && seen.leads[0][0] <= 60, `${seen.leads[0]}`);
});

for (const [mode, cruise, within] of [['drive', 13, 6], ['bike', 5, 11], ['walk', 1.4, 35]]) {
  test(`${mode}: a missed turn is noticed within ${within} s`, () => {
    for (const seed of SEEDS) {
      const { offRouteMs } = replay({ corners: [[0, 0], [0, 900]], mode, cruise, seed });
      const seconds = offRouteMs / 1000 - 500 / cruise;
      assert.ok(offRouteMs !== null && seconds > 0 && seconds <= within, `seed ${seed}: ${seconds} s`);
    }
  });
}
