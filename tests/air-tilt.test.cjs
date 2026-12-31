const test = require('node:test');
const assert = require('node:assert/strict');
const { shellEnv } = require('./helpers/shell-env.cjs');

/** Tilts the hand the way wear-remote.ts does (ask the shell what it means, deliver that) or swipes on the pad. */
function hand(env) {
  const deliver = (kind) => env.shell.receiveInput(env.makeInputEvent(
    kind === 'tilt-right' ? { type: 'swipe-right', source: 'watch', tilted: true } : { type: kind, source: 'watch' }));
  return {
    async tilt(...ways) {
      for (const way of ways) {
        const kind = env.shell.tiltInput(way);
        if (kind) await deliver(kind);
      }
    },
    pad: deliver,
  };
}

const tilting = (env) => hand(env).tilt;

test('left leads out of anything, and at the left edge of the apps to the switcher', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  assert.equal(env.where(), 'files');
  await tilt('left');
  assert.match(env.where(), /^switcher:/);

  env.shell.focusWindow('launcher');
  assert.equal(env.where(), 'grid');
  for (let i = 0; i < 12 && env.where() === 'grid'; i++) await tilt('left');
  assert.match(env.where(), /^switcher:/);
});

test('left closes a menu, up and down move in it, and right presses nothing', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  await env.send('long-press');
  const open = env.where();
  assert.notEqual(open, 'files');
  await tilt('down', 'up', 'right');
  assert.equal(env.where(), open);
  await tilt('left');
  assert.equal(env.where(), 'files');
});

test('right in an app that knows no directions does nothing, while up and down scroll', async () => {
  const env = shellEnv(), tilt = tilting(env);
  env.openApp('files');
  await tilt('right', 'down', 'up');
  assert.deepEqual(env.input, ['scroll-down', 'scroll-up']);
});

test('up and down go through the switcher wherever it lies, and never put the display out', async () => {
  for (const position of ['left', 'right', 'bottom', 'popup']) {
    const env = shellEnv({ settings: { 'display.appSwitcherPosition': position } }), tilt = tilting(env);
    env.openApp('files');
    env.openApp('timer');
    env.shell.yieldFocusToSidebar();
    const before = env.where();
    await tilt('up');
    assert.match(env.where(), /^switcher:/);
    assert.notEqual(env.where(), before, position);
    await tilt('down');
    assert.equal(env.where(), before, position);
  }
});

const inert = { actions: {}, submitFrame: async () => {}, setSurfaceVisible() {}, removeSurface() {}, reconfigureSurface() {}, onClosed() {} };

function open(env, window) {
  env.shell.registerWindow(window);
  env.shell.focusWindow(window.windowId);
}

/** An in-process window over `baseLayer`, with one entry of its own in the context menu. */
function windowOver(env, baseLayer, chosen = []) {
  const { createInProcessWindow } = env.load('ui/shell/in-process-window');
  const app = createInProcessWindow({ ...inert, appId: 'app', windowId: 'app', title: 'App', iconLetter: 'A', closeable: true, baseLayer,
    menuItems: () => [{ label: 'Own entry', onSelect: () => { chosen.push('Own entry'); } }] });
  open(env, app.window);
  return app;
}

/** Draws nothing and records what it is given. */
function recorder(env, acceptsDirectional, input = []) {
  const { GrayImage } = env.load('graphics/image');
  return { acceptsDirectional, input, handleInput: (event) => { input.push(event.type); },
    paint: (ctx) => new GrayImage(ctx.stack.getBaseSize().width, ctx.stack.getBaseSize().height) };
}

test('a tilt to the right enters a section of Settings, and never presses what is in it', async () => {
  const env = shellEnv(), { tilt, pad } = hand(env), pressed = [];
  const { SettingsPanelLayer, SettingsDescriptionOverlayLayer } = env.load('ui/dashboard/settings-panel');
  const panel = new SettingsPanelLayer([{ label: 'Display', items: [{ label: 'Brightness', onSelect: () => { pressed.push('Brightness'); } }] }]);
  windowOver(env, new SettingsDescriptionOverlayLayer(panel));
  await tilt('right', 'right', 'right');
  assert.deepEqual(pressed, []);
  await pad('swipe-right');
  assert.deepEqual(pressed, ['Brightness'], 'the first tilt did enter, and a swipe on the pad still selects');
});

test('a tilt to the right picks nothing from the menu of an app that takes directions', async () => {
  const env = shellEnv(), { tilt, pad } = hand(env), chosen = [];
  const app = windowOver(env, recorder(env, true), chosen);
  await env.send('short-then-long-press');
  const top = () => app.stack.layers.at(-1), menu = top();
  await tilt('right', 'right');
  assert.equal(top(), menu);
  assert.deepEqual(chosen, []);
  await pad('swipe-right');
  assert.deepEqual(chosen, ['Own entry']);
});

test('a tilt to the right starts, stops and removes no timers', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const env = shellEnv(), { tilt, pad } = hand(env);
  const { createTimerAppWindow } = env.load('apps/timer/timer-app');
  const { timerEngine } = env.load('apps/timer/timer-engine');
  open(env, createTimerAppWindow(inert).window);
  const timers = () => timerEngine.state.timers.length;
  await tilt('right');
  await pad('click');
  assert.equal(timers(), 0, 'the first row opens the dial');
  await tilt('right');
  assert.equal(timers(), 0);
  await pad('swipe-right');
  assert.equal(timers(), 1);
  const before = JSON.stringify(timerEngine.state);
  await tilt('right');
  assert.equal(JSON.stringify(timerEngine.state), before, 'the new timer keeps running');
  await pad('swipe-right');
  assert.notEqual(JSON.stringify(timerEngine.state), before);
});

test('an EvenHub app hears no click from a tilt to the right', async () => {
  const env = shellEnv({ native: { 'apps/evenhub/glasses-compat': { needsDisplayWarning: () => false } } }), { tilt, pad } = hand(env), heard = [];
  const { createEvenHubWindow } = env.load('apps/evenhub/evenhub-window');
  const { EvenHubSession } = env.load('apps/evenhub/session');
  const { GrayImage } = env.load('graphics/image');
  const session = Object.assign(Object.create(EvenHubSession.prototype), { page: { containers: [] }, manifest: { packageId: 'com.example.demo', name: 'Demo' },
    attachWindow() {}, paint: ({ width, height }) => new GrayImage(width, height), contextMenuItems: () => [], pushMessage: (_method, message) => { heard.push(message); } });
  open(env, createEvenHubWindow('evenhub:app:1', 'evenhub', session, inert, () => {}, () => {}).window);
  await tilt('right');
  assert.deepEqual(heard, []);
  await pad('swipe-right');
  assert.equal(heard.length, 1);
});

test('a page opened from Settings is left with a tilt, and never answered with one', async () => {
  const env = shellEnv(), { tilt, pad } = hand(env), heard = [];
  const { SettingPageLayer } = env.load('ui/dashboard/setting-page-layer');
  const { GrayImage } = env.load('graphics/image');
  const app = windowOver(env, new SettingPageLayer({ paint: () => new GrayImage(1, 1), handleInput: (event) => { heard.push(event.type); } }));
  assert.equal(app.stack.layers.length > 0, true);
  await tilt('right', 'down');
  assert.deepEqual(heard, ['scroll-down']);
  await pad('swipe-right');
  assert.deepEqual(heard, ['scroll-down', 'click']);
});

test('only a tilt to the right loses its click', () => {
  const env = shellEnv();
  const { directionalFallback } = env.load('ui/gestures');
  const meaning = (type, tilted) => directionalFallback({ type, source: 'watch', timestampMs: 0, tilted }).type;
  assert.equal(meaning('swipe-right'), 'click');
  assert.equal(meaning('swipe-right', true), 'swipe-right');
  assert.equal(meaning('swipe-left', true), 'double-click');
});

test('every key pressed on a paired keyboard is told of, typed or bound, on lit glasses or dark ones', () => {
  const env = shellEnv(), told = [];
  const { keyboardService } = env.load('g2/keyboard/service');
  keyboardService.setHost({ ready: () => true, locked: () => false, wake() {}, gesture: async () => {}, log() {}, shouldReconnect: () => false,
    keyPressed: () => told.push(env.shell.isScreenOn()) });
  const [letterA, arrowRight] = [4, 79];
  for (const lit of [true, false]) {
    if (lit) env.shell.wake('window'); else env.shell.sleep();
    for (const usage of [letterA, arrowRight]) {
      for (const down of [true, false]) keyboardService.translator.handle([{ page: 7, usage, down }]);
    }
  }
  assert.deepEqual(told, [true, true, false, false]);
});
