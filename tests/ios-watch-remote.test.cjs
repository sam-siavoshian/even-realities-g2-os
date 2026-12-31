const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');

function load(file, context = {}) {
  const sandbox = { exports: {}, console, ...context };
  sandbox.global = sandbox;
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, sandbox);
  return sandbox.exports;
}
const types = () => load('app/native/wear-bridge-types.ts');

/** What FaceclawWatchBridge.m does, as far as JS can tell. */
function fakeNative({ available = true, watchApp = true } = {}) {
  return {
    calls: [], message: null, connection: null, watchApp,
    isAvailable() { return available; },
    isWatchAppAvailable() { return this.watchApp; },
    setMessageHandlerConnectionHandler(message, connection) { this.message = message; this.connection = connection; },
    publishStateForce(json, force) { this.calls.push(['state', JSON.parse(json), force]); },
    sendEventSticky(json, sticky) { this.calls.push(['event', JSON.parse(json), sticky]); },
    sendToWatchJson(pathName, json) { this.calls.push(['send', pathName, JSON.parse(json)]); },
    sendAckOkJsReadyMessage(seq, ok, jsReady, message) { this.calls.push(['ack', seq, ok, jsReady, message]); },
  };
}
function loadBridge(native) {
  return load('app/native/wear-bridge.ios.ts', {
    FaceclawWatchBridge: { shared: () => native },
    require: () => types(),
  }).wearBridge;
}

test('iOS bridge carries the same messages as the Android one', () => {
  const native = fakeNative();
  const bridge = loadBridge(native);
  assert.equal(bridge.isAvailable(), true);
  const received = [];
  bridge.onMessage(message => received.push(message));
  native.message('/faceclaw/input', '{"gesture":"click","seq":3}');
  native.message('/faceclaw/press', 'not json');
  assert.equal(received[0].path, '/faceclaw/input');
  assert.equal(received[0].payload.gesture, 'click');
  assert.equal(Object.keys(received[1].payload).length, 0, 'a malformed payload is empty, not a crash');

  bridge.publishState({ phase: 'connected' }, true);
  bridge.sendToWatch('/faceclaw/battery/request', {});
  bridge.sendAck(received[0].nodeId, 3, false, 'refused');
  assert.deepEqual(JSON.parse(JSON.stringify(native.calls)), [
    ['state', { phase: 'connected' }, true],
    ['send', '/faceclaw/battery/request', {}],
    ['ack', 3, false, true, 'refused'],
  ]);
});

test('only streaming assistant snapshots skip the sticky application context', () => {
  const native = fakeNative();
  const bridge = loadBridge(native);
  bridge.sendEvent({ type: 'assistant', phase: 'streaming', text: 'par' });
  bridge.sendEvent({ type: 'assistant', phase: 'done', text: 'partial' });
  bridge.sendEvent({ type: 'alert', text: 'hi' });
  assert.deepEqual(native.calls.map(call => call[2]), [false, true, true]);
});

test('availability follows the watch app, and a change reaches listeners', () => {
  const native = fakeNative({ watchApp: false });
  const bridge = loadBridge(native);
  const seen = [];
  bridge.onWatchConnection(connection => seen.push(connection.reachable));
  assert.deepEqual(seen, [false], 'the current value is delivered immediately');
  native.watchApp = true;
  native.connection();
  assert.deepEqual(seen, [false, true]);
  assert.equal(bridge.getWatchConnection().watchName, 'Apple Watch');
});

test('a phone that cannot use WatchConnectivity turns the bridge into a no-op', () => {
  const native = fakeNative({ available: false });
  const bridge = loadBridge(native);
  assert.equal(bridge.isAvailable(), false);
  bridge.publishState({});
  bridge.sendEvent({ type: 'alert', text: 'x' });
  assert.equal(bridge.getWatchConnection().reachable, false);
  assert.equal(native.calls.length, 0);
});

/** A WearRemote over a fake bridge and shell. */
function loadRemote({ phase = 'disconnected', preview = false, now = 1_800_000_000_000 } = {}) {
  const bridge = {
    messageListener: null, connectionListener: null, sent: [],
    isAvailable: () => true,
    onMessage(listener) { this.messageListener = listener; return () => {}; },
    onWatchConnection(listener) { this.connectionListener = listener; listener({ reachable: true, watchName: 'Apple Watch' }); return () => {}; },
    publishState() {},
    sendEvent() {},
    sendToWatch() {},
    directLink: null,
    setDirectLink(wanted) { this.directLink = wanted; },
    sendAck(_node, seq, ok, message) { this.sent.push({ seq, ok, message }); },
  };
  const levels = { watch: null, watchCharging: null };
  const inputs = [];
  const shell = {
    onAssistantActivity() {}, onAlertShown() {},
    getBatteryLevels: () => levels,
    setBatteryLevels(update) { Object.assign(levels, update); },
    foregroundWindow: () => null, getForegroundApp: () => null, getWindows: () => [],
    isScreenOn: () => true, wake: () => true, silent: false, notices: 0, isSilentMode() { return this.silent; },
    showSilentNotice() { this.notices++; }, isAssistantAvailable: () => false,
    tiltInput: (way) => way === 'right' ? null : `swipe-${way}`,
    focus: 'window', windowId: 'launcher', opens: true,
    getFocus() { return this.focus; }, clickOnlyOpens() { return this.opens; },
    yieldFocusToSidebar() { inputs.push('to switcher'); this.focus = 'sidebar'; },
    focusWindow(id) { inputs.push(`focus ${id}`); this.windowId = id; },
  };
  const setting = value => ({ get: () => value });
  const intervals = [];
  const realDate = Date;
  const clock = { now };
  class FakeDate extends realDate { static now() { return clock.now; } }
  const state = { phase, status: '', glassesLocked: false, glassesWorn: null, silentMode: false, lastHeadsetBattery: null };
  const { WearRemote } = load('app/g2/wear-remote.ts', {
    Date: FakeDate,
    setTimeout: () => 0, clearTimeout() {},
    setInterval: fn => { intervals.push(fn); return intervals.length; },
    Number, Math, JSON,
    require: id => ({
      '../analytics/analytics': { flagAnalyticsEvent() {} },
      '../apps/evenhub/installed-apps': { getInstalledEvenHubApps: () => [], installedEvenHubAppId: id => id },
      '../native/wear-bridge': { wearBridge: bridge, WEAR_PATHS: types().WEAR_PATHS },
      '../ui/dashboard-settings': {
        glassesModelName: () => 'G1',
        onAnySettingChanged() {}, watchCanUnlockSetting: setting(true), watchCrownClockwiseNextSetting: setting(false),
        watchMirrorAssistantSetting: setting(true), watchRemoteEnabledSetting: setting(true),
        watchVibrateOnInputSetting: setting(true), watchSoundEffectsSetting: setting(false),
      },
      '../ui/gestures': { isWatchInput: event => event.source === 'watch' },
      '../native/voice-control': { voiceControlBridge: { onTranscript: () => () => {} } },
      '../ui/shell/shell': { shell },
      '../ui/shell/voice-activity': { voiceActivity: { subscribe() {}, isActive: () => false } },
      '../version': { FACECLAW_VERSION: 'test' },
    })[id] ?? {},
  });
  const remote = new WearRemote({
    apps: () => [{ appId: 'timer', title: 'Timer' }],
    injectInput: async kind => { inputs.push(kind); },
    launchApp: async () => {}, connect: async () => {}, disconnect: async () => {},
    setGlassesLocked() {}, requestShellRender() {},
    previewInputActive: () => preview,
    getState: () => state,
    appendLog() {},
  });
  const deliver = (pathName, payload) => bridge.messageListener({ path: pathName, payload, nodeId: 'apple-watch' });
  return { remote, bridge, shell, levels, inputs, intervals, clock, deliver, state };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test('gestures are refused with no display, and land on the preview without glasses', async () => {
  const none = loadRemote();
  none.deliver('/faceclaw/input', { gesture: 'click', seq: 1 });
  none.deliver('/faceclaw/press', {});
  await settle();
  assert.deepEqual(none.inputs, []);
  assert.equal(none.bridge.sent[0].ok, false);
  assert.match(none.bridge.sent[0].message, /not connected/);

  const preview = loadRemote({ preview: true });
  preview.deliver('/faceclaw/press', {});
  preview.deliver('/faceclaw/input', { gesture: 'click', seq: 2 });
  await settle();
  assert.deepEqual(preview.inputs, ['ring-press', 'click']);
  assert.equal(preview.bridge.sent[0].ok, true);

  const glasses = loadRemote({ phase: 'connected' });
  glasses.deliver('/faceclaw/input', { gesture: 'swipe-left', seq: 3 });
  await settle();
  assert.deepEqual(glasses.inputs, ['swipe-left']);
});

test('a tilted hand does what the shell says it means, or nothing', async () => {
  const { inputs, bridge, deliver } = loadRemote({ phase: 'connected' });
  ['tilt-left', 'tilt-right', 'tilt-up', 'tilt-down', 'constructor'].forEach((gesture, index) => deliver('/faceclaw/input', { gesture, seq: index + 1 }));
  await settle();
  assert.deepEqual(inputs, ['swipe-left', 'swipe-up', 'swipe-down']);
  assert.deepEqual(bridge.sent.sort((a, b) => a.seq - b.seq).map(ack => ack.ok), [true, true, true, true, false]);
});

test('gestures in the air wait while anything else is used', async () => {
  const { remote, inputs, clock, deliver } = loadRemote({ phase: 'connected' });
  let seq = 0;
  const hand = async (gesture) => { deliver('/faceclaw/input', { gesture, seq: ++seq, by: 'hand' }); await settle(); return inputs.splice(0); };
  assert.deepEqual(await hand('click'), ['click']);
  for (const touch of [
    () => remote.noteInput({ type: 'scroll-down', source: 'right-arm' }),
    () => remote.noteInput({ type: 'click', source: 'ring' }),
    () => remote.noteTouch(),
    async () => { deliver('/faceclaw/input', { gesture: 'click', seq: ++seq }); await settle(); inputs.length = 0; },
  ]) {
    await touch();
    assert.deepEqual(await hand('click'), []);
    clock.now += 1400;
    assert.deepEqual(await hand('tilt-left'), []);
    clock.now += 200;
    assert.deepEqual(await hand('tilt-left'), ['swipe-left']);
  }
  remote.noteInput({ type: 'display-wake' });
  remote.noteInput({ type: 'swipe-left', source: 'watch' });
  assert.deepEqual(await hand('click'), ['click'], 'neither a wake nor the hand itself is a touch');
  remote.noteTouch();
  assert.deepEqual(await hand('long-press-release'), ['long-press-release'], 'talking always ends');
});

test('a gesture in the air that arrives late does nothing', async () => {
  const { inputs, bridge, clock, deliver } = loadRemote({ phase: 'connected' });
  deliver('/faceclaw/input', { gesture: 'tilt-left', seq: 1, by: 'hand', id: clock.now - 1600 });
  deliver('/faceclaw/input', { gesture: 'tilt-down', seq: 2, by: 'hand', id: clock.now - 300 });
  await settle();
  assert.deepEqual(inputs, ['swipe-down']);
  assert.deepEqual(bridge.sent.map(ack => ack.ok), [true, true], 'and buzzes nobody');
});

test('two pinches wake dark glasses whatever was touched before, even a little late', async () => {
  const { remote, shell, inputs, clock, deliver } = loadRemote({ phase: 'connected' });
  let isOn = false, wakes = 0;
  shell.isScreenOn = () => isOn;
  shell.wake = () => { wakes++; return true; };
  const hand = async (path, payload) => { deliver(path, { ...payload, seq: 1, by: 'hand' }); await settle(); };
  remote.noteTouch();
  await hand('/faceclaw/command', { command: 'wake', id: clock.now - 4000 });
  assert.equal(wakes, 1);
  // The watch still thinks they are lit.
  await hand('/faceclaw/input', { gesture: 'double-click', id: clock.now });
  assert.deepEqual(inputs.splice(0), ['double-click']);
  await hand('/faceclaw/input', { gesture: 'click', id: clock.now });
  await hand('/faceclaw/command', { command: 'wake', id: clock.now - 5100 });
  assert.equal(wakes, 1, 'far too late');
  isOn = true;
  await hand('/faceclaw/input', { gesture: 'double-click', id: clock.now });
  assert.deepEqual(inputs, [], 'lit glasses in use are left alone');
});

test('in silent mode a hand in the air does nothing, and the watch itself is told why', async () => {
  const { shell, inputs, bridge, deliver } = loadRemote({ phase: 'connected' });
  shell.silent = true;
  let seq = 0, wakes = 0;
  shell.wake = () => { wakes++; return false; };
  for (const gesture of ['double-click', 'click', 'click-began', 'tilt-down']) deliver('/faceclaw/input', { gesture, seq: ++seq, by: 'hand' });
  deliver('/faceclaw/command', { command: 'wake', seq: ++seq, by: 'hand' });
  await settle();
  assert.deepEqual([inputs, shell.notices, wakes], [[], 0, 0]);
  deliver('/faceclaw/command', { command: 'wake', seq: ++seq });
  await settle();
  assert.deepEqual([shell.notices, wakes], [1, 0]);
  // The shell answers this one itself (takeSilentInput).
  deliver('/faceclaw/input', { gesture: 'double-click', seq: ++seq });
  await settle();
  assert.deepEqual(inputs, ['double-click']);
  assert.ok(bridge.sent.every(ack => ack.ok));
});

const gesture = async (remote, name) => {
  remote.deliver('/faceclaw/input', { gesture: name, seq: 1 });
  await settle();
};

test('a click that only opens something happens as it begins, and once', async () => {
  const remote = loadRemote({ phase: 'connected' });
  await gesture(remote, 'click-began');
  assert.deepEqual(remote.inputs, ['click']);
  await gesture(remote, 'click');
  assert.deepEqual(remote.inputs, ['click'], 'not again when it turns out a single one');
  await gesture(remote, 'click');
  assert.deepEqual(remote.inputs, ['click', 'click'], 'the next one counts');

  remote.shell.opens = false;
  await gesture(remote, 'click-began');
  assert.equal(remote.inputs.length, 2, 'a click that does something waits');
  await gesture(remote, 'click');
  assert.equal(remote.inputs.length, 3);
});

test('an early click whose outcome got lost does not swallow a later one', async () => {
  const remote = loadRemote({ phase: 'connected' });
  await gesture(remote, 'click-began');
  remote.clock.now += 2000;
  await gesture(remote, 'click');
  assert.deepEqual(remote.inputs, ['click', 'click']);
});

test('an early click is held back where a click would be refused or act differently', async () => {
  const locked = loadRemote({ phase: 'connected' });
  locked.state.glassesLocked = true;
  await gesture(locked, 'click-began');
  assert.deepEqual(locked.inputs, []);
  const off = loadRemote();
  await gesture(off, 'click-began');
  assert.deepEqual(off.inputs, []);
});

test('a double click after an early one goes back from where it was made', async () => {
  // In the switcher: the click entered the window.
  const switcher = loadRemote({ phase: 'connected' });
  switcher.shell.focus = 'sidebar';
  await gesture(switcher, 'click-began');
  switcher.shell.focus = 'window';
  await gesture(switcher, 'double-click');
  assert.deepEqual(switcher.inputs, ['click', 'to switcher', 'double-click']);

  // On the home screen: it opened an app, which must not get the double click.
  const home = loadRemote({ phase: 'connected' });
  home.shell.foregroundWindow = () => ({ windowId: home.shell.windowId });
  await gesture(home, 'click-began');
  home.shell.windowId = 'timer';
  await gesture(home, 'double-click');
  assert.deepEqual(home.inputs, ['click', 'focus launcher', 'double-click']);

  // Within a window: once to undo the click, once for the double click itself.
  const inside = loadRemote({ phase: 'connected' });
  await gesture(inside, 'click-began');
  await gesture(inside, 'double-click');
  assert.deepEqual(inside.inputs, ['click', 'double-click', 'double-click']);
});

test('the direct link is offered while the glasses are in use', () => {
  const remote = loadRemote({ phase: 'connected' });
  remote.remote.publishNow(false);
  assert.equal(remote.bridge.directLink, true);
  remote.state.glassesWorn = false;
  remote.remote.publishNow(false);
  assert.equal(remote.bridge.directLink, false);
});

test('a watch battery report is shown, kept while fresh, and dropped once stale', async () => {
  const { levels, intervals, clock, deliver, bridge } = loadRemote({ phase: 'connected' });
  deliver('/faceclaw/battery', { battery: 64, charging: true, at: clock.now });
  await settle();
  assert.equal(levels.watch, 64);
  assert.equal(levels.watchCharging, true);
  assert.equal(bridge.sent.length, 0, 'battery reports are never acked');

  const tick = () => intervals.forEach(fn => fn());
  clock.now += 3 * 60 * 60_000;
  tick();
  assert.equal(levels.watch, 64, 'a closed watch app reports rarely; three hours is still shown');
  clock.now += 2 * 60 * 60_000;
  tick();
  assert.equal(levels.watch, null, 'five hours says the watch is gone');
});

test('a battery report found long after it was left is not shown as current', async () => {
  const { levels, clock, deliver } = loadRemote({ phase: 'connected' });
  deliver('/faceclaw/battery', { battery: 90, charging: false, at: clock.now - 5 * 60 * 60_000 });
  await settle();
  assert.equal(levels.watch, null);
  // A live report without a timestamp is current by definition, as Wear OS's always are.
  deliver('/faceclaw/battery', { battery: 80, charging: false });
  await settle();
  assert.equal(levels.watch, 80);
});

test('a watch that does not know its battery shows no level, not an empty one', async () => {
  const { levels, deliver } = loadRemote({ phase: 'connected' });
  deliver('/faceclaw/battery', { battery: 50, charging: false });
  await settle();
  assert.equal(levels.watch, 50);
  deliver('/faceclaw/battery', { battery: null, charging: false });
  await settle();
  assert.equal(levels.watch, null);
});

test('the mirrored state carries the Apple Watch feedback settings', () => {
  const state = loadRemote({ preview: true }).remote.buildState();
  assert.equal(state.vibrateOnInput, true);
  assert.equal(state.soundEffects, false);
});

test('the mirrored state names the glasses for the charging line', () => {
  assert.equal(loadRemote({ phase: 'charging' }).remote.buildState().glassesModel, 'G1');
});

test('the mirrored state says when gestures are landing on the preview', () => {
  const state = loadRemote({ preview: true }).remote.buildState();
  assert.equal(state.preview, true);
  assert.equal(state.connected, false);
  assert.equal(loadRemote({ phase: 'connected' }).remote.buildState().connected, true);
});
