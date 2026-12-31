const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const { mapsRoute } = require('./helpers/navigate-tracks.cjs');

const load = loader({ JSON, Math }, { '../../native/mapbox': {} });
const APP = 'app/apps/navigate/';
const { GrayImage } = load('app/graphics/image.ts');
const { drawSign } = load(APP + 'maneuver-icons.ts');
const { TURN_LABELS, readInstruction, readArrival } = load(APP + 'instruction.ts');
const { turnFromMapbox } = load(APP + 'maps-service.ts');
const { parseRoutes } = load(APP + 'mapkit-parse.ts');

const TURNS = Object.keys(TURN_LABELS);
const paint = (sign, size) => { const image = new GrayImage(size, size, 0); drawSign(image, 0, 0, size, sign, 255); return image.withDrawsBaked().pixels; };
/** How far right of the middle the bright part sits. */
const lean = (pixels, size) => { let sum = 0, count = 0; pixels.forEach((value, i) => { if (value > 200) { sum += (i % size) - size / 2; count++; } }); return sum / count; };

test('every turn has words and a sign of its own, large and in the tray', () => {
  const seen = new Map();
  for (const turn of TURNS) {
    assert.ok(TURN_LABELS[turn], turn);
    const large = paint({ turn }, 200);
    assert.ok(large.filter((value) => value > 200).length > 200 * 200 * 0.06, `${turn} is bold`);
    assert.ok(Math.max(...large) >= 250, `${turn} is as bright as it gets`);
    assert.ok(paint({ turn }, 18).some((value) => value > 200), `${turn} in the tray`);
    const key = large.join();
    assert.equal(seen.get(key), undefined, `${turn} looks like ${seen.get(key)}`); seen.set(key, turn);
  }
});

test('left and right are mirror images', () => {
  for (const right of TURNS.filter((turn) => turn.endsWith('right'))) {
    const [a, b] = [paint({ turn: right }, 200), paint({ turn: right.replace('right', 'left') }, 200)];
    let off = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[Math.floor(i / 200) * 200 + 199 - (i % 200)]) > 128) off++;
    assert.ok(off < 200 * 200 * 0.02, `${right}: ${off} pixels differ`);
  }
});

test('whatever Mapbox can say has a sign', () => {
  const types = ['turn', 'new name', 'depart', 'arrive', 'merge', 'on ramp', 'off ramp', 'fork', 'end of road', 'continue', 'roundabout', 'rotary', 'roundabout turn', 'exit roundabout', 'exit rotary', 'notification', 'something new'];
  const modifiers = ['', 'uturn', 'sharp right', 'right', 'slight right', 'straight', 'slight left', 'left', 'sharp left', 'something new'];
  for (const type of types) for (const modifier of modifiers) assert.ok(TURN_LABELS[turnFromMapbox(type, modifier)], `${type} ${modifier}`);
  assert.deepEqual([['turn', 'left'], ['turn', 'uturn'], ['fork', 'slight left'], ['merge', 'slight right'], ['off ramp', 'slight right'], ['on ramp', 'left'], ['arrive', 'left'], ['roundabout', 'right'], ['end of road', 'sharp right']].map((said) => turnFromMapbox(...said)),
    ['left', 'uturn-left', 'keep-left', 'merge-right', 'exit-right', 'exit-left', 'arrive-left', 'roundabout', 'sharp-right']);
});

test('what Apple Maps says is read by its words, then by the bend', () => {
  for (const [said, bend, turn] of [
    ['Turn left onto Pine St', 0, 'left'], ['Turn right', 0, 'right'], ['Make a sharp left onto Hill Rd', 0, 'sharp-left'], ['Take a slight right onto Elm St', 0, 'slight-right'],
    ['Bear left onto Elm St', 0, 'slight-left'], ['Keep right onto I-80', 0, 'keep-right'], ['Keep left at the fork', 0, 'keep-left'], ['Make a U-turn', 178, 'uturn-left'],
    ['Make a right U-turn', 0, 'uturn-right'], ['Turn around', -170, 'uturn-left'], ['Merge onto US-101 N', 30, 'merge-right'], ['Merge left onto US-101 N', 0, 'merge-left'],
    ['Take exit 12 toward Town', 0, 'exit-right'], ['Take exit 12 on the left', 0, 'exit-left'], ['Take the ramp onto I-280 S', -40, 'exit-left'],
    ['At the roundabout, take the third exit onto Lake Rd', 0, 'roundabout'], ['Take the stairs', 0, 'stairs'], ['Continue onto Oak St', 80, 'right'], ['Rechts abbiegen', 90, 'right'],
    ['Turn left onto Right Way', 0, 'left'], ['Turn right onto Exit Rd', 0, 'right'], ['Turn left onto Merge Ave', 0, 'left'],
  ]) assert.equal(readInstruction(said, bend)?.turn, turn, said);
  assert.equal(readInstruction('Continue onto Oak St', 3), null, 'nothing to do');
  for (let bend = -180; bend <= 180; bend++) assert.ok(TURN_LABELS[readInstruction('Go', bend)?.turn ?? 'straight'], `${bend}`);
  assert.deepEqual(['The destination is on your left', 'The destination is on your right', 'Arrive at the destination'].map(readArrival), ['arrive-left', 'arrive-right', 'arrive']);
});

/** Up to a roundabout from the south, and out `exitDeg` from straight on, the way traffic goes there. */
function roundabout(exitDeg, isClockwise, RADIUS = 15) {
  const way = isClockwise ? -1 : 1, corners = [];
  const sweep = 180 - way * exitDeg; // around from the south, against the clock where traffic keeps right
  for (let deg = 0; deg <= sweep; deg += 10) { const angle = (-90 + way * deg) * Math.PI / 180; corners.push([RADIUS * Math.cos(angle), 200 + RADIUS + RADIUS * Math.sin(angle)]); }
  const out = [Math.sin(exitDeg * Math.PI / 180), Math.cos(exitDeg * Math.PI / 180)];
  const end = [out[0] * 200, 200 + RADIUS + out[1] * 200];
  return parseRoutes(JSON.stringify({ routes: [mapsRoute([['', [0, 0], [0, 0]], ['At the roundabout, take the second exit onto Lake Rd', [0, 0], [0, 200]], ['Arrive', [0, 200], ...corners.slice(1), end]])] }), 'drive')[0].maneuvers[0];
}
test('a roundabout is drawn with the exit to take, whichever side traffic keeps to', () => {
  for (const radius of [10, 15, 25, 40]) for (const isClockwise of [false, true]) for (const exitDeg of [-135, -90, -45, 0, 45, 90, 135]) {
    const { turn, exit, ring } = roundabout(exitDeg, isClockwise, radius);
    assert.deepEqual([turn, exit, ring?.clockwise], ['roundabout', 2, isClockwise], `${radius} m ${exitDeg} ${isClockwise}`);
    assert.ok(Math.abs(ring.exitDeg - exitDeg) <= 15, `${radius} m: exit at ${ring.exitDeg}, not ${exitDeg}`);
  }
  assert.ok(lean(paint({ turn: 'roundabout', ring: { exitDeg: 90, clockwise: false } }, 200), 200) > 10);
  assert.ok(lean(paint({ turn: 'roundabout', ring: { exitDeg: -90, clockwise: true } }, 200), 200) < -10);
});
