const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

const APPS = ['terminal', 'spotify', 'navigate', 'notifications', 'timer', 'health'].map((appId) => ({ appId, label: appId, icon: 'file' }));

/** Boards left running by a failed test would keep the process alive. */
const boards = [];
afterEach(() => { for (const board of boards.splice(0)) board.stop(); });

function lookUp(settings = {}, native = {}) {
  const env = shellEnv({ settings: { 'glanceboard.layout': 'home', ...settings }, native });
  const shortcuts = env.load('apps/glanceboard/shortcuts');
  const opened = [];
  shortcuts.connectShortcuts({ listApps: () => APPS, openEditor: () => opened.push('editor') });
  const { GlanceBoard } = env.load('apps/glanceboard/board');
  let renders = 0;
  const board = new GlanceBoard(() => renders++);
  boards.push(board);
  const input = (type) => board.handleInput(env.makeInputEvent({ type, source: 'ring' }));
  return { env, shortcuts, opened, board, input, renders: () => renders };
}
const ids = (shortcuts) => shortcuts.getShortcuts().map((app) => app?.appId ?? null);
/** Objects made in another realm compare by value only. */
const plain = (value) => JSON.parse(JSON.stringify(value));

test('scrolling picks a shortcut and a tap opens it; until then a tap is not for the board', () => {
  const h = lookUp({ 'glanceboard.shortcut.1': 'none' });
  h.board.start();
  assert.equal(h.input('click'), null, 'nothing is picked by accident');
  assert.equal(h.input('double-click'), null);
  assert.equal(h.input('scroll-down'), 'handled');
  assert.deepEqual(plain(h.input('click')), { launch: 'terminal' });
  h.input('swipe-right');
  assert.deepEqual(plain(h.input('click')), { launch: 'navigate' }, 'an empty place is passed over');
  h.input('scroll-up'); h.input('scroll-up');
  assert.deepEqual(plain(h.input('click')), { launch: 'timer' }, 'and it goes round');
  h.board.setStandby(true); h.board.setStandby(false);
  assert.equal(h.input('click'), null, 'the next look up starts afresh');
  h.board.stop();
});

test('without shortcuts, or on a grid of cards, the board leaves every input to the shell', () => {
  for (const settings of [{ 'glanceboard.home.slot.3': 'none' }, { 'glanceboard.layout': '2x2' },
    Object.fromEntries([0, 1, 2, 3, 4].map((index) => [`glanceboard.shortcut.${index}`, 'none']))]) {
    const h = lookUp(settings);
    h.board.start();
    for (const type of ['scroll-down', 'scroll-up', 'click']) assert.equal(h.input(type), null);
    h.board.stop();
  }
});

test('an app has one place in the row: choosing it elsewhere swaps, and one that is gone leaves its place empty', () => {
  const { shortcuts, env } = lookUp();
  assert.deepEqual(ids(shortcuts), ['terminal', 'spotify', 'navigate', 'notifications', 'timer']);
  shortcuts.setShortcut(0, 'timer');
  assert.deepEqual(ids(shortcuts), ['timer', 'spotify', 'navigate', 'notifications', 'terminal']);
  shortcuts.setShortcut(1, 'health');
  shortcuts.setShortcut(2, null);
  assert.deepEqual(ids(shortcuts), ['timer', 'health', null, 'notifications', 'terminal']);
  env.values.set('glanceboard.shortcut.3', 'uninstalled');
  assert.equal(ids(shortcuts)[3], null);
});

test('the batteries shown are those with a known charge', () => {
  const h = lookUp();
  h.env.shell.getBatteryLevels = () => ({ watch: 64, watchCharging: true, headset: 0, headsetCharging: false, ring: null, ringCharging: null });
  const { readBatteries } = h.env.load('apps/glanceboard/batteries');
  assert.deepEqual(readBatteries().map(({ device, percent, charging }) => [device, percent, charging]),
    [['phone', 80, false], ['watch', 64, true], ['glasses', 0, false]]);
});

test('the clock turns with the minute', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 1, 10, 0, 50) });
  const { onEveryMinute } = lookUp().env.load('apps/glanceboard/minute-tick');
  const seen = [];
  const stop = onEveryMinute(() => seen.push(new Date().getUTCMinutes()));
  t.mock.timers.tick(9_000);
  assert.deepEqual(seen, []);
  t.mock.timers.tick(2_000);
  t.mock.timers.tick(60_000);
  assert.deepEqual(seen, [1, 2]);
  stop();
  t.mock.timers.tick(120_000);
  assert.deepEqual(seen, [1, 2]);
});

function openLayer(h, makeLayer) {
  let layer;
  h.env.openApp('editor', { baseLayer: { paint: (ctx) => { h.ctx = ctx; return new (h.env.load('graphics/image').GrayImage)(1, 1); }, handleInput: (_event, ctx) => { h.ctx = ctx; ctx.stack.push(layer = makeLayer()); } }, wrap: false });
  return h.env.send('click').then(() => layer);
}

test('the editor: scroll to a part of the screen, tap, choose, and it is there', async () => {
  const h = lookUp();
  const { HomeEditorLayer } = h.env.load('apps/glanceboard/home-editor');
  let closed = 0;
  await openLayer(h, () => new HomeEditorLayer(() => {}, () => closed++));
  const top = () => h.ctx.stack.top;
  await h.env.send('scroll-down', 'click');
  assert.equal(top().title, 'Left card');
  const row = top().items.findIndex((item) => item.label === 'Notifications');
  assert.ok(row >= 0);
  top().items[row].onSelect(h.ctx);
  assert.equal(h.env.values.get('glanceboard.home.slot.1'), 'notifications');
  await h.env.send('scroll-down', 'scroll-down', 'click');
  assert.equal(top().title, 'Shortcut 1');
  top().items.find((item) => item.label === 'health').onSelect(h.ctx);
  assert.equal(ids(h.shortcuts)[0], 'health');
  await h.env.send('double-click');
  assert.equal(closed, 1, 'double tap leaves');
});

test('the angle page: up and down move the line and save, a tap is done, and the sensor stops with it', async () => {
  let listener = null;
  const reports = [];
  const h = lookUp({}, { 'native/imu': {
    addImuListener: (fn) => { listener = fn; return () => { listener = null; }; },
    setImuReportEnabled: (on) => reports.push(on),
    imuPitchDegrees: (reading) => reading.pitch,
  } });
  const { LookUpAngleLayer } = h.env.load('apps/glanceboard/look-up-angle');
  const { glanceAngleSetting } = h.env.load('apps/glanceboard/glanceboard-settings');
  glanceAngleSetting.set('20');
  await openLayer(h, () => new LookUpAngleLayer('editor', () => {}));
  await h.env.send('scroll-up', 'scroll-up');
  assert.equal(glanceAngleSetting.get(), '30');
  await h.env.send('scroll-down');
  assert.equal(glanceAngleSetting.get(), '25');
  assert.deepEqual(reports, [true]);
  listener({ x: 1, y: 0, z: 0, source: 1, pitch: 28 });
  h.ctx.stack.top.paint(h.ctx);
  for (let i = 0; i < 40; i++) await h.env.send('scroll-up');
  assert.equal(glanceAngleSetting.get(), glanceAngleSetting.values.at(-1), 'it stops at the top');
  await h.env.send('click');
  assert.deepEqual(reports, [true, false]);
  assert.equal(listener, null);
});
