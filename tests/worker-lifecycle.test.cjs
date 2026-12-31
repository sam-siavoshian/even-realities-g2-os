const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const sent = [], stopped = [], removed = [], focused = [], timers = new Map(), published = [];
  let kills = 0, resolveSurface;
  const worker = { postMessage: message => sent.push(message), terminate: () => kills++ };
  const shellWindows = new Map(), immersive = new Set(), screen = { on: true, silent: false, front: undefined, wakes: 0, slept: [] };
  const load = loader({ global: {}, setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; }, clearTimeout: fn => timers.delete(fn) }, {
    '../../graphics/image': {}, './chrome-layer': { windowIcon() {} },
    '../../assistant/tool-registry': { toolRegistry: { removeAppTools() {} } },
    './geometry': { appViewport: () => (immersive.has('game') ? { width: 640, height: 480 } : { width: 576, height: 288 }),
      setAppImmersive: (appId, on) => { if (immersive.has(appId) === on) return false; if (on) immersive.add(appId); else immersive.delete(appId); return true; } },
    '../../native/frame-timings': { logFrame() {} }, './worker-state': { publishWorkerState: (...args) => published.push(args) },
    './shell': { shell: { registerWindow: w => shellWindows.set(w.windowId, w), setTrayIcon() {},
      focusWindow: id => { focused.push(id); screen.front = id; }, isWindowFocused: () => false,
      getWindows: () => [...shellWindows.values()], foregroundWindow: () => (screen.front ? { windowId: screen.front } : undefined),
      isScreenOn: () => screen.on, isSilentMode: () => screen.silent, wake: () => { screen.on = true; screen.wakes++; }, sleepFromWindow: id => screen.slept.push(id) } },
  });
  const { WorkerAppHost } = load('app/ui/shell/worker-window.ts');
  const host = new WorkerAppHost({ appId: 'game', worker, onStopping: () => stopped.push(host),
    configureSurface: () => new Promise(resolve => { resolveSurface = resolve; }),
    setSurfaceVisible() {}, removeSurface: id => removed.push(id), requestShellRender() {} });
  return { host, screen, immersive, shellWindows, sent, stopped, timers, removed, focused, published, get kills() { return kills; },
    ready: () => worker.onmessage({ data: { type: 'worker-ready' } }),
    reply: data => worker.onmessage({ data }),
    open: id => host.openWindow({ windowId: id, title: id, focus: true }),
    surfaceReady: () => resolveSurface(),
  };
}

test('last window drains close cleanup, then exits the worker and releases its cached host', () => {
  const f = fixture(); f.ready(); const a = f.open('a'), b = f.open('b');
  a.close(); assert.equal(f.sent.some(m => m.type === 'check-idle'), false);
  b.close(); assert.deepEqual(f.sent.slice(-2).map(m => m.type), ['close-window', 'check-idle']);
  f.reply({ type: 'publish-state', key: 'test', state: 1 });
  f.reply({ type: 'worker-idle' });
  assert.equal(f.stopped.length, 1); assert.equal(f.kills, 0);
  assert.equal(f.sent.at(-1).type, 'shutdown');
  assert.deepEqual(f.published.at(-1), ['test', undefined]);
  f.reply({ type: 'open-window-request', windowId: 'late', title: 'late' });
  assert.equal(f.host.windowCount(), 0);
  f.reply({ type: 'worker-stopped' }); f.reply({ type: 'worker-stopped' });
  assert.equal(f.kills, 1); assert.equal(f.timers.size, 0);
  assert.throws(() => f.open('reopen'), /shutting down/);
});

test('an app can take the whole display, and closing its window gives it back', async () => {
  const f = fixture(); f.ready(); const window = f.open('a'); f.surfaceReady(); await flush();
  f.reply({ type: 'set-immersive', windowId: 'a', on: true }); f.surfaceReady(); await flush();
  assert.equal(f.immersive.has('game'), true);
  const { viewport } = f.sent.filter(m => m.type === 'resize-window').at(-1); assert.equal(`${viewport.width}x${viewport.height}`, '640x480');
  const resizes = f.sent.filter(m => m.type === 'resize-window').length;
  f.reply({ type: 'set-immersive', windowId: 'a', on: true }); await flush();
  assert.equal(f.sent.filter(m => m.type === 'resize-window').length, resizes, 'nothing new');
  window.close(); assert.equal(f.immersive.size, 0);
  f.reply({ type: 'set-immersive', windowId: 'a', on: true }); assert.equal(f.immersive.size, 0, 'a closed window has no say');
});

test('a window woken in passing leaves the app that was in front there again, unless it was used', async () => {
  const f = fixture(); f.ready(); f.open('a'); f.surfaceReady(); await flush();
  const wake = () => f.reply({ type: 'wake-window', windowId: 'a', passing: true });
  const dark = async () => { f.screen.on = false; f.shellWindows.get('a').setScreenOn(false); await flush(); };
  f.screen.front = 'clock'; wake(); assert.deepEqual([f.screen.wakes, f.screen.front], [0, 'clock'], 'a lit display is left alone');
  f.screen.on = false; f.screen.silent = true; wake(); assert.deepEqual([f.screen.wakes, f.screen.front], [0, 'clock'], 'and so is silent mode');
  f.screen.silent = false; wake(); assert.deepEqual([f.screen.wakes, f.screen.front], [1, 'a']);
  await dark(); assert.equal(f.screen.front, 'clock');
  wake(); f.shellWindows.get('a').handleInput({ type: 'click' }, 1); await dark(); assert.equal(f.screen.front, 'a', 'the wearer took it up');
  f.reply({ type: 'sleep-window', windowId: 'a' }); assert.deepEqual(f.screen.slept, ['a']);
});

test('closing before worker-ready still delivers open/close/idle in order', async () => {
  const f = fixture(); f.open('loading').close(); assert.equal(f.sent.length, 0);
  f.ready(); assert.deepEqual(f.sent.map(m => m.type), ['open-window', 'close-window', 'check-idle']);
  f.surfaceReady(); await flush(); assert.deepEqual(f.focused, []);
  f.reply({ type: 'worker-idle' }); f.reply({ type: 'worker-stopped' }); assert.equal(f.kills, 1);
});

test('a late idle report cannot kill a reopened window, and background ownership can end later', () => {
  const f = fixture(); f.ready(); f.open('first').close();
  // A background worker does not report idle while it still owns connections.
  assert.equal(f.stopped.length, 0);
  const reopened = f.open('second'); f.reply({ type: 'worker-idle' });
  assert.equal(f.stopped.length, 0);
  reopened.close(); f.reply({ type: 'worker-idle' });
  assert.equal(f.stopped.length, 1);
  for (const timeout of [...f.timers.keys()]) timeout();
  assert.equal(f.kills, 1, 'a hung shutdown cannot leave the thread alive');
});

test('Terminal stays alive only for a configured visible-layout widget and an enabled valid connection', () => {
  const settings = new Map([['glanceboard.layout', '2x2']]);
  const load = loader({}, { '../../native/settings-store': {
    getStringSetting: (key, fallback) => settings.get(key) ?? fallback,
  } });
  const { hasTerminalBackgroundWork } = load('app/apps/terminal/background.ts');
  settings.set('terminal.connections', JSON.stringify([{ id: 'test', url: 'g2mirror://token@localhost', enabled: true }]));
  assert.equal(hasTerminalBackgroundWork(), false);
  settings.set('glanceboard.quadrants.slot.1', 'terminal'); assert.equal(hasTerminalBackgroundWork(), true);
  settings.set('glanceboard.enabled', false); assert.equal(hasTerminalBackgroundWork(), true, 'configured cards also appear in the Glanceboard app');
  settings.delete('glanceboard.quadrants.slot.1'); settings.set('glanceboard.quadrants.slot.5', 'terminal');
  assert.equal(hasTerminalBackgroundWork(), false);
  settings.set('glanceboard.layout', '2x3'); assert.equal(hasTerminalBackgroundWork(), true);
  for (const connections of [[], [{ id: 'test', url: 'invalid' }], [{ id: 'test', url: 'g2mirror://token@localhost', enabled: false }]]) {
    settings.set('terminal.connections', JSON.stringify(connections)); assert.equal(hasTerminalBackgroundWork(), false);
  }
});

test('worker shutdown unregisters the isolate settings observer before acknowledging', () => {
  const calls = [];
  const { finishWorkerShutdown } = loader({ global: { postMessage: message => calls.push(message.type) } }, {
    '../../native/settings-store': { disposeSettingsStore: () => calls.push('dispose') },
  })('app/ui/shell/worker-lifecycle.ts');
  finishWorkerShutdown(); assert.deepEqual(calls, ['dispose', 'worker-stopped']);
});

test('every app worker answers idle checks and shutdown; Terminal releases controls only on shutdown', () => {
  const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
  for (const app of ['blocks', 'flappy', 'freecell', 'minesweeper', 'navigate', 'pinball', 'roam', 'terminal']) {
    const path = `app/apps/${app}/${app}-app.worker.ts`;
    const source = ts.createSourceFile(path, fs.readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const statements = source.statements.filter(s =>
      ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) && s.expression.left.getText(source) === 'global.onmessage' ||
      app === 'terminal' && ts.isFunctionDeclaration(s) && s.name?.text === 'reportIdle' ||
      app === 'terminal' && ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && s.expression.expression.getText(source) === 'onSettingsStoreChanged');
    const messages = [], cleanup = []; let background = true, changed;
    const context = { global: {}, windows: new Map(), controls: new Map([['one', 1], ['two', 2]]),
      post: message => messages.push(message.type), hasTerminalBackgroundWork: () => background,
      finishWorkerShutdown: () => cleanup.push('shutdown'), stopControl: value => cleanup.push(value),
      onSettingsStoreChanged: callback => { changed = callback; },
    };
    vm.runInNewContext(ts.transpileModule(statements.map(s => s.getText(source)).join('\n'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText, context);
    context.global.onmessage({ data: { type: 'check-idle' } });
    if (app === 'terminal') {
      assert.deepEqual(messages, []); assert.equal(context.controls.size, 2);
      background = false; changed('glanceboard.quadrants.slot.1');
    }
    assert.deepEqual(messages, ['worker-idle'], app);
    assert.deepEqual(cleanup, [], 'idle reports must not tear down a concurrently reopened app');
    context.global.onmessage({ data: { type: 'shutdown' } });
    assert.deepEqual(cleanup, app === 'terminal' ? [1, 2, 'shutdown'] : ['shutdown']);
    if (app === 'terminal') assert.equal(context.controls.size, 0);
  }
});

test('both controllers remove only the retiring host and create a fresh worker on relaunch', () => {
  const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript');
  for (const platform of ['dashboard', 'ios-preview']) {
    const path = `app/g2/${platform}-controller.ts`;
    const source = ts.createSourceFile(path, fs.readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const controller = source.statements.find(s => ts.isClassDeclaration(s) && s.name.text.endsWith('Controller'));
    const method = controller.members.find(s => s.name?.getText(source) === 'ensureWorkerHost');
    const context = { exports: {}, WorkerAppHost: class { constructor(options) { this.options = options; } } };
    vm.runInNewContext(ts.transpileModule(`export class Controller { ${method.getText(source)} }`, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    }).outputText, context);
    const host = new context.exports.Controller(); host.appHosts = new Map();
    const first = host.ensureWorkerHost('flappy', () => ({}));
    assert.equal(host.ensureWorkerHost('flappy', assert.fail), first);
    first.options.onStopping(); assert.equal(host.appHosts.size, 0);
    const next = host.ensureWorkerHost('flappy', () => ({})); assert.notEqual(next, first);
    first.options.onStopping(); assert.equal(host.appHosts.get('flappy'), next);
  }
});

test('a worker window holds the screen on only while it asks to, and never after closing', () => {
  const f = fixture(); f.ready(); const a = f.open('a'), b = f.open('b');
  assert.equal(a.keepsScreenOn(), false);
  f.reply({ type: 'set-keeps-screen-on', windowId: 'a', on: true });
  assert.equal(a.keepsScreenOn(), true); assert.equal(b.keepsScreenOn(), false);
  f.reply({ type: 'set-keeps-screen-on', windowId: 'a', on: false }); assert.equal(a.keepsScreenOn(), false);
  f.reply({ type: 'set-keeps-screen-on', windowId: 'a', on: true }); a.close(); assert.equal(a.keepsScreenOn(), false);
  f.reply({ type: 'set-keeps-screen-on', windowId: 'a', on: true }); assert.equal(f.open('a').keepsScreenOn(), false);
});
