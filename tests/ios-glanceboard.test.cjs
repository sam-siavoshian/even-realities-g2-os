const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const images = require('../.test-build/app/graphics/image.js');
const events = require('../.test-build/app/g2/events.js');
const version = require('../.test-build/app/version.js');

function load(file, modules, globals = {}) {
  const context = { exports: {}, require: id => {
    if (!(id in modules)) throw new Error(`Unstubbed import: ${id}`);
    return modules[id];
  }, ...globals };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  return context.exports;
}
const planes = load('app/graphics/plane.ts', { './image': images });
const timings = load('app/native/frame-timings.ts', {});
const LAUNCHER_GRAY = 75;

let glassesType = 'g2';

function fixture() {
  const relay = { available: true, starts: 0, client: null, message: undefined };
  const observers = new Map(), phoneState = { protectedDataAvailable: true };
  let settingsChanged, remoteHost, controller, bridge = null;
  let now = 1000, nextTask = 0, screenOn = true, lastInputAt = now, shellOptions;
  const agentBridge = [];
  const boardInput = { answer: null };
  /** The Navigate window with a route being followed, as its worker publishes it. */
  const trip = { windowId: undefined };
  // The angle sent to the glasses each time, and how to tell the controller of a new time zone.
  const lookUp = { applied: [], timeZoneChanged: null };
  const battery = {};
  const logFile = { text: '', writes: 0, appends: 0, failing: false,
    writeTextSync(text) { this.writes++; this.text = text; },
    appendTextSync(text, onError) { this.appends++; if (this.failing) onError(new Error('disk full')); else this.text += text; } };
  const watchRemote = { host: null, touches: 0 };
  const tasks = new Map(), sent = [], previews = [], received = [], errors = [];
  // The keyboard bridge's service, as the controller sees it: what it was told, and the host it was given.
  const keyboard = { host: null, calls: [], setHost(host) { this.host = host; }, linkReady() { this.calls.push('ready'); },
    linkLost(release) { this.calls.push(release ? 'lost+release' : 'lost'); }, retryNow() { this.calls.push('retry'); }, handleUnhandledKey() {} };
  const boardStats = { starts: 0, stops: 0, paints: 0, standby: null, requestRender: null };
  const registered = [], inProcessApps = [];
  const settings = { silent: false, lock: true, enabled: true, tap: true, hold: true, tilt: true, duration: 3000, angle: 20, depth: 0, screenTimeoutMs: null };
  const clock = { Date: class extends Date { static now() { return now; } },
    setTimeout: (fn, ms) => { tasks.set(++nextTask, { fn, at: now + ms }); return nextTask; },
    clearTimeout: id => tasks.delete(id), setInterval: (fn, ms) => { tasks.set(++nextTask, { fn, at: now + ms, every: ms }); return nextTask; },
    clearInterval: id => tasks.delete(id) };
  const { GlanceHost } = load('app/g2/glance-host.ts', {
    '../graphics/image': images, '../graphics/plane': planes,
    '../graphics/glyph-wire': { prepareFrameDraws: () => null }, '../native/frame-timings': timings,
    '../ui/shell/geometry': { minWindowTop: () => 48 },
    '../util/render-freshness': { beginRenderPass() {}, endRenderPass: () => false },
    './glance-state': require('../.test-build/app/g2/glance-state.js'),
  }, clock);
  const launcherPixels = new Uint8Array(640 * 480).fill(LAUNCHER_GRAY), fullRect = { x: 0, y: 0, width: 640, height: 480 };
  const window = { windowId: 'launcher', surfaceId: 'launcher', appId: 'launcher', title: 'Apps',
    // The launcher repaints into whichever display target the controller has after a switch.
    requestRender() { void controller?.displayReady.then(() => controller.display?.submitSurfaceFrame('launcher', launcherPixels, fullRect, 'launcher')); }, setScreenOn() {} };
  const shell = {
    configure: options => { shellOptions = options; }, registerWindow: window => registered.push(window), focusWindow() {},
    wake: () => { if (shell.silent) return; screenOn = true; lastInputAt = now; shellOptions.onScreenStateChanged(true); },
    sleep: () => { screenOn = false; shellOptions.onScreenStateChanged(false); },
    // The real shell's idle rule, without the dialogs that hold it off.
    applyScreenTimeout: () => {
      const timeoutMs = shellOptions.getScreenTimeoutMs();
      if (timeoutMs === null || !screenOn || now - lastInputAt < timeoutMs) return false;
      shell.sleep();
      return true;
    },
    // The real shell's silent mode, without its notice.
    silent: false, isSilentMode() { return this.silent; }, takeSilentInput() { return this.silent; },
    setSilentMode(silent) { this.silent = silent; if (silent) this.sleep(); else this.wake(); },
    isScreenOn: () => screenOn, getWindows: () => [window], foregroundWindow: () => window,
    // Only the launcher is open, which counts as no app.
    getForegroundApp: () => null, getBatteryLevels: () => battery,
    setBatteryLevels: levels => Object.assign(battery, levels), underlayDim: () => 1, getFocus: () => 'app', hasOverlay: () => false,
    describeInputTarget: () => 'test app',
    inputChangesShell: false, scenes: 0, settles: 0, settlePaint() { this.settles++; },
    paintScene() { this.scenes++; return new Uint8Array([0, 0]); }, paintSurface: () => [{ image: new images.GrayImage(640, 480, 0), x: 0, y: 0 }],
    receiveInput: async input => {
      received.push(input);
      lastInputAt = now;
      if (input.type === 'display-wake' || !screenOn && input.type === 'double-click') shell.wake();
      return { shell: shell.inputChangesShell, window: false };
    },
  };
  // Both display targets share a minimal compositor (z-ordered opaque and
  // color-keyed surfaces, visibility, blanking) so the pixel assertions below
  // exercise layering, blanking and lock surfaces.
  class Display {
    surfaces = new Map(); blanked = false; depths = [];
    async configureCompositorScreen() {}
    async configureSurface(id, options) {
      const previous = this.surfaces.get(id);
      const pixels = previous?.width === options.width && previous.height === options.height
        ? previous.pixels : new Uint8Array(options.width * options.height);
      this.surfaces.set(id, { ...options, pixels, visible: previous?.visible ?? true });
    }
    async removeSurface(id) { this.surfaces.delete(id); this.changed(); }
    async setSurfaceVisible(id, visible) { const surface = this.surfaces.get(id); if (surface) surface.visible = visible; this.changed(); }
    async setSurfaceDepth(id, depth) { this.depths.push([id, depth]); }
    async setUnderlayDim() { this.changed(); }
    async setScreenBlanked(blanked) { this.blanked = blanked; this.changed(); }
    preloads = 0;
    async preloadSurface(id) { assert.equal(id, 'glance'); assert.equal(this.surfaces.get(id).visible, false); this.preloads++; }
    isSurfaceCurrent(id, fingerprint) { return this.surfaces.get(id)?.fingerprint === fingerprint; }
    async submitSurfaceFrame(id, pixels, rect, fingerprint) {
      const surface = this.surfaces.get(id);
      if (!surface) throw new Error(`Unknown surface: ${id}`);
      surface.fingerprint = fingerprint; this.frames = (this.frames ?? 0) + 1;
      for (let y = 0; y < rect.height; y++) {
        surface.pixels.set(pixels.subarray(y * rect.width, (y + 1) * rect.width), (rect.y + y) * surface.width + rect.x);
      }
      this.changed();
    }
    async submitShellScene() { this.changed(); }
    getCompositePreview() {
      const output = new Uint8Array(640 * 480);
      if (this.blanked) return output;
      for (const s of [...this.surfaces.values()].filter(s => s.visible).sort((a, b) => a.zOrder - b.zOrder)) {
        for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
          const value = s.pixels[y * s.width + x];
          if (s.transparency !== 'color-key' || value) output[(s.y + y) * 640 + s.x + x] = value;
        }
      }
      return output;
    }
    changed() {}
  }
  class PreviewDisplayTarget extends Display {
    activate(fn) { this.onFrame = fn; } release() { this.onFrame = null; }
    changed() { this.onFrame?.(); }
    waitForFrameFinished() { return Promise.resolve('composited'); }
  }
  const noop = () => () => {};
  class FaceclawCommunicatorBridge extends Display {
    phase = 'disconnected'; listeners = {};
    constructor(addresses) { super(); bridge = this; this.addresses = addresses; }
    on(kind, fn) { this.listeners[kind] = fn; return () => { if (this.listeners[kind] === fn) delete this.listeners[kind]; }; }
    onStateChange(fn) { return this.on('state', fn); } onRingEvent(fn) { return this.on('ring', fn); }
    onWearState(fn) { return this.on('wear', fn); } onSilentMode(fn) { return this.on('silent', fn); } onBatteryState(fn) { return this.on('battery', fn); } onCaseState(fn) { return this.on('case', fn); } onFirmwareInfo(fn) { return this.on('firmware', fn); }
    onFrameMetrics(fn) { return this.on('metrics', fn); } onPreviewAnimationFrame() { return noop(); } addCompassListener() { return noop(); } onAncsRelayFrame() { return noop(); }
    onAncsAuthorization() { return noop(); } setRequiresAncs() {} ancsRelayAvailable() { return relay.available; } rightWriteLimit() { return 20; } onPhoneLockSignal() {}
    async writeRawToRight() {} async configureBrightness() {} async setBrightness() {} async enableWearDetectionAndRequestState() {} silentAsked = 0; async setSilentMode() { this.silentAsked++; } async playBuzzerSequence() {} async close() {}
    emitState(phase, status = phase) { if (phase === 'connected' || phase === 'disconnected') this.phase = phase; this.listeners.state?.({ phase, status }); }
    emitRing(input) { this.listeners.ring?.(input); }
    emitWear(wearing) { this.listeners.wear?.(wearing); }
    emitBattery(state) { this.listeners.battery?.(state); }
    emitCase(state) { this.listeners.case?.(state); }
    wakeLease = [];
    async setFaceclawWakeLeaseEnabled(enabled) { this.wakeLease.push([enabled, this.phase]); return false; }
    async start() { this.emitState('connected', 'Connected.'); }
    async disconnect() { this.emitState('disconnected', 'Disconnected.'); }
    waitForFrameFinished() { return Promise.resolve('sent'); }
    changed() { if (this.phase === 'connected') sent.push(this.getCompositePreview()); }
  }
  const provider = {
    isEnabled: () => settings.enabled, showOnTap: () => settings.tap,
    showOnLongPress: () => settings.hold, showOnHeadTilt: () => settings.tilt,
    tapTimeoutMs: () => settings.duration, tiltTimeoutMs: () => 60_000, depth: () => settings.depth,
    createBoard: requestRender => ({ handleInput: () => boardInput.answer, stop: () => boardStats.stops++,
      start: (standby = false) => { boardStats.starts++; boardStats.standby = standby; boardStats.requestRender = requestRender; },
      setStandby: standby => { boardStats.standby = standby; },
      paint: () => { boardStats.paints++; return new images.GrayImage(100, 80, 200); } }),
  };
  const inputMonitor = load("app/ui/input-monitor.ts", {});
  const modules = {
    "../ui/input-monitor": inputMonitor,
    '../version': version,
    '../apps/launcher/removed-apps': { isAppRemoved: () => false },
    '../ui/notification-groups': { isQuietNotification: () => false },
    '../remote/service': { startRemoteInput(host) { remoteHost = host; } },
    '../assistant/system-tools': { registerSystemTools() {} },
    '../assistant/window-tools': { registerWindowTools() {} },
    '../assistant/navigate-tools': { registerNavigateTools() {} },
    '../assistant/roam-tools': { registerRoamTools() {} },
    '../assistant/bridge-sync': { syncAssistantBridge: () => agentBridge.push('sync'), stopAssistantBridge: () => agentBridge.push('stop') },
    "../native/ios-navigation-sensors": {},
    '../native/notification-icons.ios': { bindIosNotifications() {}, iosNotificationsChanged() {}, onAndroidNotificationsChanged: () => () => {}, onIosNotificationPopup: () => () => {}, readActiveNotifications: () => [] },
    '../native/notification-sources': { shouldShowNotificationOnGlasses: () => true },
    "../native/compass.ios": { bindCompassSession() {}, receiveCompassEvent() {} },
    '../native/bandwidth-benchmark.ios': { bindBandwidthBenchmarkSession() {} },
    '@nativescript/core': { File: { fromPath: () => logFile },
      knownFolders: { documents: () => ({ path: '/tmp' }) }, path },
    '../native/ios-voice-input': { iosVoiceInput: { handleSessionEnded() {}, stopPhoneCapture() {}, setRawSession() {}, recordTo() {}, onSpeechEnd: () => () => {}, onTranscript: () => () => {}, warmUp() {} } },
    '../native/cloud-stt-provider': { transcriptionKey: voice => voice.provider },
    '../ui/shell/voice-activity': { voiceActivity: { setActive() {}, isActive: () => false, subscribe: () => () => {} } },
    '../native/faceclaw-communicator.ios': { FaceclawCommunicatorBridge, resolveIosPeripherals: async addresses => addresses },
    '../native/preview-display.ios': { PreviewDisplayTarget },
    '../g1/firmware/g1v0-image': { G1V0_IMAGE: { version: '0.5.65' } },
    './ancs-client': { ANCS_FIRMWARE_VERSION: 16, AncsClient: class { state = 'disconnected'; constructor() { relay.client = this; }
      start() { this.state = 'starting'; relay.starts++; } stop(message) { this.state = 'disconnected'; relay.message = message; }
      stopCommand() { return new Uint8Array(); } resume() {} receive() { return false; } } },
    '../native/nightscout-bridge': { nightscoutBridge: { async start() {}, async stop() {} } },
    '../native/weather': { weatherBridge: { setSessionActive() {} } },
    './glance-host': { GlanceHost }, './events': events,
    './glance-state': require('../.test-build/app/g2/glance-state.js'),
    './head-angle': { applyGlanceAngle: () => lookUp.applied.push(settings.angle), glassesHeadUpTrigger: () => null, syncGlanceAngleOriginal() {} },
    '../apps/glanceboard/glanceboard-settings': { glanceAngleTriggerDegrees: () => settings.angle, glanceTapTimeoutMs: () => settings.duration },
    '../ui/shell/worker-state': { readWorkerState: () => trip.windowId },
    '../apps/navigate/trip-state': { NAVIGATE_TRIP_STATE: 'navigate' },
    '../native/time-zone': { followTimeZone: listener => { lookUp.timeZoneChanged = listener; } },
    '../apps/launcher/removed-apps': { isAppRemoved: () => false },
    '../ui/notification-groups': { isQuietNotification: () => false },
    './silent-mode': load('app/g2/silent-mode.ts', { '../ui/shell/shell': { shell },
      '../ui/dashboard-settings': { onAnySettingChanged() {}, silentModeSetting: { get: () => settings.silent, set: value => { settings.silent = value; } } } }, clock),
    // Whole-panel mirror: the pixel assertions below index the full 640x480 preview.
    './phone-preview-crop': { phonePreviewCrop: () => null, mirrorToPanelFraction: (_crop, nx, ny) => ({ nx, ny }) },
    './lock-screen': { LOCK_SCREEN_SURFACE_ID: 'lock-screen', LOCK_SCREEN_TIMEOUT_MS: 15_000, createLockScreenImage: () => new images.GrayImage(640, 480, 123) },
    './glasses-presence': load('app/g2/glasses-presence.ts', {}),
    './glasses-display-state': require('../.test-build/app/g2/glasses-display-state.js'),
    './device-addresses': { loadDeviceAddresses: () => ({ right: 'AA', left: 'BB', ring: '' }) }, './ios-peripheral-identity': { deviceAddressError: () => null },
    './ring-connection': { directRingRole: () => 'glasses', handRingBackToGlassesIfNeeded: () => false, noteRingSessionMode() {} },
    './wear-remote': { WearRemote: class { constructor(host) { watchRemote.host = host; } schedulePublish() {} noteInput() {} noteTouch() { watchRemote.touches++; } } },
    './firmware-compat': load('app/g2/firmware-compat.ts', { '../version': version }), './reconnect-policy': load('app/g2/reconnect-policy.ts', {}),
    './keyboard/service': { keyboardService: keyboard },
    './ring-connection': { directRingRole: () => 'phone', noteRingSessionMode() {}, handRingBackToGlassesIfNeeded: () => false },
    '../apps/launcher': { launcherEntries: () => [] },
    '../apps/evenhub/installed-apps': {}, '../apps/evenhub/manager': { onPhoneShownChanged: () => () => {}, phoneUiButton: () => null },
    '../apps/evenhub/updates': {}, '../apps/evenhub': {},
    '../apps/launcher/launcher-app': { createLauncherWindow: () => window, LAUNCHER_SURFACE_ID: 'launcher' },
    '../apps/notifications/notifications-app': { NOTIFICATIONS_SURFACE_ID: 'window:notifications', NOTIFICATIONS_WINDOW_ID: 'notifications',
      createNotificationsAppWindow: options => {
        const app = { options, window: { windowId: 'notifications', surfaceId: 'window:notifications', appId: 'notifications', heightMode: 'min' } };
        inProcessApps.push(app);
        return app;
      } },
    '../apps/all-apps': { ALL_APPS: [{ appId: 'glanceboard', glanceboard: provider }] },
    '../apps/onboarding/onboarding-progress': { claimGlassesOnboardingAutoLaunch: () => false },
    '../ui/shell/worker-window': {}, '../ui/shell/in-process-window': {},
    '../ui/dashboard-settings': new Proxy({ glassesTypeSetting: { get: () => glassesType }, glassesModelName: () => glassesType.toUpperCase(), brightnessSetting: { get: () => 'auto' }, brightnessSettingToLevel: () => null, getBrightnessPreferences: () => ({ auto: true, level: 50, minimum: 2, maximum: 100, curve: '0:0,1000:100', fadeMs: 280 }), lockScreenEnabledSetting: { get: () => settings.lock }, screenTimeoutSetting: { get: () => settings.screenTimeoutMs }, screenTimeoutSettingToMs: ms => ms, effectiveRingConnectionMode: () => 'glasses', ringConnectionModeSetting: { get: () => 'glasses' }, onAnySettingChanged: fn => { settingsChanged = fn; return () => {}; }, previewColorSetting: { get: () => 'white' }, saveRecordingSetting: { get: () => false }, voiceProviderSetting: { get: () => 'moonshine' } }, { get: (known, name) => known[name] ?? { get: () => '' } }),
    '../native/phone-battery': { readPhoneBatteryState: () => ({ battery: 80, charging: false }) },
    '../apps/ios-availability': { iosAppUnavailableReason: () => null },
    '../graphics/glyph-wire': { prepareFrameDraws: () => null },
    '../graphics/plane': planes, '../graphics/image': images,
    '../ui/gestures': { ...load('app/ui/gestures.ts', {}), makeInputEvent: event => event }, '../ui/layers': { noopLayerActions: {} },
    '../apps/files/text-viewer': {},
    '../ui/shell/shell': { shell, rawInputEventToInputEvent: event => ({
      ringInput: event.ringInput, timestampMs: now,
      type: event.kind === 'display-wake' ? 'display-wake'
        : ({ 0: 'click', 1: 'scroll-up', 2: 'scroll-down', 3: 'double-click', 9: 'long-press',
          10: 'long-press-release', 11: 'short-then-long-press' })[event.eventType] ?? 'unknown', source: 'ring',
    }) },
    '../ui/shell/geometry': {
      appViewportRect: () => ({ x: 0, y: 0, width: 640, height: 480 }),
      windowEdges: () => ({ top: 'offscreen', right: 'offscreen', bottom: 'offscreen', left: 'offscreen' }),
    },
  };
  const { IosPreviewController } = load('app/g2/ios-preview-controller.ts', modules, {
    ...clock, global: {}, console: { log() {}, warn() {}, error: text => errors.push(text) },
    UIDevice: { currentDevice: {} }, UIApplication: { sharedApplication: phoneState },
    UIApplicationProtectedDataWillBecomeUnavailable: 'lock', UIApplicationProtectedDataDidBecomeAvailable: 'unlock',
    UIDeviceBatteryLevelDidChangeNotification: 'level', UIDeviceBatteryStateDidChangeNotification: 'state',
    NSNotificationCenter: { defaultCenter: { addObserverForNameObjectQueueUsingBlock(name, _object, _queue, fn) { observers.set(name, fn); return name; }, removeObserver(name) { observers.delete(name); } } },
    NSOperationQueue: { mainQueue: {} },
  });
  controller = new IosPreviewController((pixels, pad) => previews.push({ pixels, pad: { ...pad } }), message => errors.push(message));
  window.requestRender();
  controller.resume();
  async function drain() { await controller.inputQueue; await controller.glance.queue; }
  async function advance(ms) {
    now += ms;
    for (const [id, task] of [...tasks]) {
      if (task.at > now || !tasks.has(id)) continue;
      if (task.every) task.at = now + task.every;
      else tasks.delete(id);
      task.fn();
    }
    await drain();
  }
  async function render() { await drain(); await advance(33); await drain(); assert.deepEqual(errors, []); }
  async function hardware(type, source = 2, ringTick) {
    const input = { kind: type === 12 ? 'display-wake' : 'sys-event', containerName: '', eventType: type, eventSource: source,
      systemExitReasonCode: 0, frameId: 0 };
    if (ringTick !== undefined) input.ringInput = { type: type === 3 ? 2 : 1, tick: ringTick, aux: 0, speed: 0 };
    bridge.emitRing(input);
    await render();
  }
  async function phone(type, origin = 'ring') { controller.gesture(type, origin); await render(); }
  async function connect() { await controller.connect(); await render(); }
  return { trip, lookUp, boardInput, relay, controller, shell, battery, logFile, errors, remoteHost, keyboard, keyboardChanged: session => shellOptions.onKeyboardInputChanged(session), settings, phoneState, observers,
    get shellOptions() { return shellOptions; }, registered, inProcessApps, agentBridge,
    get bridge() { return bridge; }, connect, wear: wearing => bridge.emitWear(wearing), settingsChanged: () => settingsChanged(), sent, previews, received, watchRemote, boardStats, hardware, phone, advance, render,
    now: () => now, pendingTimers: () => [...tasks.values()].map(task => task.at - now) };
}
test('the session is told which glasses it drives, as a G2 session gets nowhere on a G1', async () => {
  for (const type of ['g1', 'g2']) {
    glassesType = type;
    const f = fixture();
    await f.connect();
    assert.equal(f.bridge.addresses.glassesType, type);
    assert.ok('right' in f.bridge.addresses && 'left' in f.bridge.addresses, 'the arms still come with it');
  }
  glassesType = 'g2';
});

test('a G2 session asks for the wake lease before it starts, so Even AI and the dashboard stay away; a G1 has none', async () => {
  for (const [type, expected] of [['g2', [[true, 'disconnected']]], ['g1', []]]) {
    glassesType = type;
    const f = fixture();
    await f.connect();
    assert.deepEqual(f.bridge.wakeLease, expected);
    assert.equal(f.controller.state.phase, 'connected', 'the reply of a session that has not started is no failure');
  }
  glassesType = 'g2';
});

test('a link that comes back asks for the notification relay again; a G1 without one is told to update', async () => {
  const f = fixture();
  await f.connect();
  const firmware = { leftVersion: 'g1v0 0.5.65', rightVersion: 'g1v0 0.5.65', extension: 'Faceclaw/38' };
  f.bridge.listeners.firmware(firmware);
  assert.equal(f.relay.starts, 1);
  // Connected and running: nothing to do.
  f.bridge.emitState('connected');
  assert.equal(f.relay.starts, 1);
  // The firmware's relay ended with the link, so the client must not go on thinking it's ready.
  f.bridge.emitState('retrying', 'Reconnecting');
  assert.equal(f.relay.client.state, 'disconnected');
  f.bridge.emitState('connected');
  assert.equal(f.relay.starts, 2);
  f.bridge.emitState('retrying', 'Reconnecting');
  f.relay.available = false;
  f.bridge.emitState('connected');
  assert.equal(f.relay.starts, 2);
  assert.match(f.relay.message, /firmware 0\.5\.65/);
});
const assertBlank = pixels => assert.ok(pixels.every(p => p === 0));
const assertBoard = pixels => {
  assert.equal(pixels[48 * 640 + 270], 200);
  assert.equal(pixels[0], 0, 'opaque Glanceboard hides the retained app and shell');
};

test('an untouched display turns off after the Screen timeout setting, and any input restarts the wait', async () => {
  const f = fixture(); await f.connect();
  f.settings.screenTimeoutMs = 30_000;
  await f.advance(29_000); assert.equal(f.shell.isScreenOn(), true);
  await f.hardware(1);
  await f.advance(29_000); assert.equal(f.shell.isScreenOn(), true, 'the swipe counted as activity');
  await f.advance(2_000); await f.render();
  assert.equal(f.shell.isScreenOn(), false);
  assert.equal(f.bridge.blanked, true, 'the lenses go dark, not only the shell state');
  await f.hardware(3); assert.equal(f.shell.isScreenOn(), true, 'a double tap still wakes it');
  f.settings.screenTimeoutMs = null;
  await f.advance(600_000); assert.equal(f.shell.isScreenOn(), true, '"Never" keeps it on');
});

test('silent mode reaches the pad and the watch remote, outlives the link and ends with the same hold', async () => {
  const f = fixture(); await f.connect();
  f.bridge.listeners.silent(true); await f.render();
  assert.equal(f.previews.at(-1).pad.label, 'Silent mode');
  assert.equal(f.bridge.silentAsked, 1, 'the glasses are told to leave their own');
  f.bridge.listeners.silent(false); await f.advance(2_000); await f.render();
  assert.equal(f.previews.at(-1).pad.label, 'Silent mode');
  assert.equal(f.bridge.blanked, true);
  f.bridge.emitState('retrying'); f.bridge.emitState('connected'); await f.render();
  assert.equal(f.previews.at(-1).pad.label, 'Silent mode');
  f.wear(false); f.wear(true); await f.render();
  assert.equal(f.shell.isScreenOn(), false, 'putting them on');
  f.bridge.listeners.silent(false); f.bridge.listeners.silent(true); await f.render();
  assert.equal(f.shell.isScreenOn(), true);
  assert.equal(f.previews.at(-1).pad.label, 'Launcher');
});

test('the lock notice turns itself off, even with the Screen timeout set to Never', async () => {
  const f = fixture(); await f.connect();
  f.wear(false); f.observers.get('lock')(); await f.render();
  f.wear(true); await f.render();
  assert.equal(f.shell.isScreenOn(), true);
  await f.advance(16_000);
  assert.equal(f.shell.isScreenOn(), false);
});

test('while the screen is off the board is kept ready, painted and uploaded, and a head tilt only reveals it', async () => {
  const f = fixture(); await f.connect();
  assert.equal(f.boardStats.starts, 0, 'nothing is kept while the regular UI shows');
  f.shell.sleep(); await f.render();
  assert.deepEqual([f.boardStats.starts, f.boardStats.standby, f.bridge.preloads], [1, true, 1]);
  assertBlank(f.sent.at(-1));

  await f.hardware(12); assertBoard(f.sent.at(-1));
  assert.deepEqual([f.boardStats.starts, f.boardStats.standby], [1, false], 'the same board shows, with nothing to start');
  await f.hardware(15); assertBlank(f.sent.at(-1));
  assert.deepEqual([f.boardStats.stops, f.boardStats.standby], [0, true], 'it goes back to being ready');

  // Whatever changes in the dark is gathered: one repaint soon, then one per ten seconds.
  const paints = f.boardStats.paints;
  for (let i = 0; i < 60; i++) { f.boardStats.requestRender(); await f.advance(500); }
  assert.ok(f.boardStats.paints - paints >= 3 && f.boardStats.paints - paints <= 5, `${f.boardStats.paints - paints} repaints in 30 s`);
  assertBlank(f.sent.at(-1));

  await f.hardware(3); assert.equal(f.shell.isScreenOn(), true);
  assert.equal(f.boardStats.stops, 1, 'the regular UI woke, so the board stops');
  const after = f.boardStats.paints;
  await f.advance(60_000); assert.equal(f.boardStats.paints, after);
});

test('a board is not kept ready while the glasses are locked or the Glanceboard is off', async () => {
  const f = fixture(); await f.connect(); f.shell.sleep(); await f.render();
  f.wear(false); f.observers.get('lock')(); await f.render();
  assert.equal(f.boardStats.starts, f.boardStats.stops, 'locked');
  f.observers.get('unlock')(); await f.render();
  if (f.shell.isScreenOn()) { f.shell.sleep(); await f.render(); }
  assert.equal(f.boardStats.starts, f.boardStats.stops + 1, 'ready again once unlocked');
  f.settings.enabled = false; f.settingsChanged(); await f.render();
  assert.equal(f.boardStats.starts, f.boardStats.stops, 'turned off');
});

test('waking before the board got ready leaves none running', async () => {
  const f = fixture(); await f.connect();
  f.shell.sleep(); f.shell.wake(); await f.render();
  assert.equal(f.boardStats.starts, f.boardStats.stops);
});

test('a lit display left alone repaints only as the clock turns, on the minute', async () => {
  const f = fixture(); await f.connect();
  await f.advance(120_000 - f.now() % 60_000); await f.render(); // Just past a minute.
  const before = f.shell.scenes;
  for (let second = 0; second < 58; second++) await f.advance(1000);
  assert.equal(f.shell.scenes, before);
  await f.advance(2000); await f.render();
  assert.equal(f.shell.scenes, before + 1);
});

test('with the display off nothing runs or repaints until it wakes', async () => {
  const f = fixture(); await f.connect();
  f.shell.sleep(); await f.render();
  assert.equal(f.bridge.blanked, true);
  await f.advance(60_000); // The log is written a moment later.
  const scenes = f.shell.scenes;
  assert.deepEqual(f.pendingTimers(), [], 'no clock and no screen timeout to wake the phone for');
  f.shellOptions.requestShellRender();
  f.bridge.emitBattery({ battery: 55, chargingStatus: 0 });
  f.observers.get('level')();
  await f.render();
  assert.equal(f.shell.scenes, scenes);
  f.bridge.emitState('retrying'); await f.render();
  assert.equal(f.previews.at(-1).pad.label, 'Glasses disconnected', 'the phone still follows the session');
  f.bridge.emitState('connected'); await f.render();
  assert.equal(f.shell.scenes, scenes);
  await f.hardware(3);
  assert.equal(f.shell.scenes > scenes, true); assert.equal(f.bridge.blanked, false);
  assert.ok(f.pendingTimers().includes(1000 - 33), 'the screen timeout runs again');
});

test('a session that starts with the display off still gets its empty scene', async () => {
  const f = fixture(); await f.render();
  f.shell.sleep(); await f.render();
  const scenes = f.shell.scenes;
  await f.connect();
  assert.equal(f.shell.scenes, scenes + 1);
});

test('a battery poll that reads the same levels again repaints nothing', async () => {
  const f = fixture(); await f.connect();
  const reading = { battery: 70, chargingStatus: 0, ringBattery: 40, ringChargingStatus: 0 };
  f.bridge.emitBattery(reading); await f.render();
  const scenes = f.shell.scenes, previews = f.previews.length;
  f.bridge.emitBattery({ ...reading }); await f.render();
  assert.deepEqual([f.shell.scenes, f.previews.length], [scenes, previews]);
  f.bridge.emitBattery({ ...reading, battery: 69 }); await f.render();
  assert.equal(f.shell.scenes, scenes + 1);
});

test('the glasses confirming a frame does not redraw the phone preview', async () => {
  const f = fixture(); await f.connect();
  f.bridge.listeners.metrics(); await f.render(); // The first traffic paints the clock.
  const previews = f.previews.length, frames = f.controller.state.frames;
  f.bridge.listeners.metrics(); await f.render();
  assert.equal(f.controller.state.frames, frames + 1);
  assert.equal(f.previews.length, previews);
});

test('a window that repaints to the same picture submits nothing', async () => {
  const f = fixture(); await f.connect();
  f.shellOptions.openNotificationsWindow(); await f.render();
  const [app] = f.inProcessApps, planes = value => [{ image: new images.GrayImage(640, 480, value), x: 0, y: 0 }];
  await app.options.submitFrame(planes(90));
  const frames = f.bridge.frames;
  await app.options.submitFrame(planes(90));
  assert.equal(f.bridge.frames, frames);
  await app.options.submitFrame(planes(91));
  assert.equal(f.bridge.frames, frames + 1);
});

test('the screen timeout stops with the runtime', async () => {
  const f = fixture(); await f.render();
  f.settings.screenTimeoutMs = 30_000;
  f.controller.pause(); await f.advance(60_000);
  assert.equal(f.shell.isScreenOn(), true);
});

test('phone preview gestures use Glanceboard; losing runtime cleans up holds and timers', async () => {
  const f = fixture(); f.shell.sleep();
  await f.phone('tap', 'mirror'); assertBoard(f.previews.at(-1).pixels);
  await f.phone('double-tap', 'mirror'); assert.equal(f.shell.isScreenOn(), true);
  f.shell.sleep(); await f.phone('long-press', 'ring');
  await f.phone('long-press-release', 'ring'); assertBlank(f.previews.at(-1).pixels);
  await f.phone('short-then-long-press', 'ring'); assert.equal(f.controller.glance.isVisible(), true);
  f.controller.pause(); await f.render(); assert.equal(f.controller.glance.isVisible(), false);
  assert.equal(f.boardStats.starts, f.boardStats.stops);
  f.controller.resume(); await f.render(); assertBlank(f.previews.at(-1).pixels);
  assert.deepEqual([f.boardStats.starts, f.boardStats.standby], [f.boardStats.stops + 1, true], 'still asleep, so a board is ready');
});

test('a hand tilted to the right arrives as a swipe that says so', async () => {
  const f = fixture();
  await f.connect();
  f.shell.wake('window');
  f.received.length = 0;
  await f.watchRemote.host.injectInput('tilt-right');
  await f.watchRemote.host.injectInput('swipe-right');
  assert.deepEqual(f.received.map(({ type, tilted }) => [type, tilted]), [['swipe-right', true], ['swipe-right', undefined]]);
});

test('typing on a paired keyboard holds off the hand in the air', async () => {
  const f = fixture();
  await f.connect();
  const before = f.watchRemote.touches;
  f.keyboard.host.keyPressed();
  assert.equal(f.watchRemote.touches, before + 1);
});

test('the watch pad names what the next gesture lands on, and reads "Display off" while the display sleeps', async () => {
  const f = fixture(), pad = () => f.previews.at(-1).pad;
  // No glasses: the headless preview's screen stands in for them.
  await f.render();
  assert.deepEqual(pad(), { label: 'Launcher', asleep: false, detail: '' });
  f.shell.getForegroundApp = () => ({ appId: 'music', title: 'Music' }); await f.phone('tap', 'watch');
  assert.deepEqual(pad(), { label: 'Music', asleep: false, detail: '' });
  // Asleep, the foreground window is not what a gesture reaches: the pad says so, with the wake hint.
  f.shell.sleep(); await f.render();
  assert.deepEqual(pad(), { label: 'Display off', asleep: true, detail: '' });
  // The Glanceboard shows over a sleeping shell, as on Android.
  await f.phone('tap', 'mirror'); assertBoard(f.previews.at(-1).pixels);
  assert.equal(pad().label, 'Display off');
  await f.phone('double-tap', 'watch');
  assert.deepEqual(pad(), { label: 'Music', asleep: false, detail: '' });

  await f.connect();
  assert.equal(pad().label, 'Music');
  f.shell.sleep(); await f.render();
  assert.deepEqual(pad(), { label: 'Display off', asleep: true, detail: '' });
  // A dropped link outranks the screen state: nothing reaches the glasses.
  f.bridge.emitState('retrying', 'Reconnecting'); await f.render();
  assert.deepEqual(pad(), { label: 'Glasses disconnected', asleep: false, detail: '' });
});

test('the agent bridge follows the runtime: synced as it starts and on each settings change, dropped when it stops', async () => {
  const f = fixture(); await f.render();
  assert.deepEqual(f.agentBridge, ['sync'], 'the runtime started with the page in the foreground');
  f.settingsChanged();
  assert.deepEqual(f.agentBridge, ['sync', 'sync'], 'bridge-sync itself ignores changes to unrelated settings');
  f.controller.pause(); await f.render();
  assert.deepEqual(f.agentBridge, ['sync', 'sync', 'stop'], 'no glasses and no page: iOS will suspend the app');
  f.controller.resume(); await f.render();
  assert.equal(f.agentBridge.at(-1), 'sync');
  await f.connect(); f.agentBridge.length = 0;
  f.controller.pause(); await f.render();
  assert.deepEqual(f.agentBridge, [], 'a glasses session keeps the runtime, and the bridge, up in the background');
});

test('keyboard sessions cannot deliver text after the glasses lock or phone leaves the foreground', () => {
  const f = fixture();
  let editor;
  f.controller.onKeyboardInputChanged = session => { editor = session; };
  const calls = [];
  f.keyboardChanged({ targets: [{ id: 'app', label: 'Type into App' }],
    setText: text => calls.push(['text', text]), send: () => calls.push(['send']),
    sendTo: id => calls.push(['target', id]), discard: () => calls.push(['discard']) });
  editor.setText('hello'); editor.sendTo('app');
  assert.deepEqual(calls, [['text', 'hello'], ['target', 'app']]);
  f.controller.glassesLocked = true;
  editor.setText('locked'); editor.send(); editor.sendTo('app');
  assert.equal(calls.length, 2);
  f.controller.glassesLocked = false; f.controller.pause();
  editor.setText('background'); editor.sendTo('app');
  assert.equal(calls.length, 2);
  editor.discard(); assert.deepEqual(calls.at(-1), ['discard']);
});


test('ring battery reported through the glasses reaches the shell while connected', async () => {
  const f = fixture();
  await f.connect();
  f.bridge.emitBattery({ battery: 70, chargingStatus: 0, ringBattery: 55, ringChargingStatus: 1 });
  assert.deepEqual([f.battery.headset, f.battery.ring, f.battery.ringCharging], [70, 55, true]);
  // An unavailable ring reading clears the indicator; the headset keeps its last level.
  f.bridge.emitBattery({ battery: -1, chargingStatus: 0, ringBattery: -1, ringChargingStatus: -1 });
  assert.deepEqual([f.battery.headset, f.battery.ring, f.battery.ringCharging], [70, null, null]);
  f.bridge.emitBattery({ battery: 70, chargingStatus: 0, ringBattery: 40, ringChargingStatus: 0 });
  assert.deepEqual([f.battery.ring, f.battery.ringCharging], [40, false]);
  await f.controller.disconnect(); await f.render();
  assert.deepEqual([f.battery.ring, f.battery.ringCharging], [null, null]);
});

test('the charging case reading reaches the shell and keeps its level once the glasses leave the case', async () => {
  const f = fixture();
  await f.connect();
  f.bridge.emitCase({ battery: 64, charging: true, docked: true });
  assert.deepEqual([f.battery.case, f.battery.caseCharging], [64, true]);
  // Out of the case there is no level, and whether the case is on USB is unknown.
  f.bridge.emitCase({ battery: null, charging: false, docked: false });
  assert.deepEqual([f.battery.case, f.battery.caseCharging], [64, null]);
});

test('the switcher can open the Notifications window in the background, once, with a live surface', async () => {
  const f = fixture();
  await f.render();
  const opened = f.shellOptions.openNotificationsWindow();
  assert.equal(opened.opened, true);
  const [app] = f.inProcessApps;
  assert.equal(opened.window, app);
  assert.ok(f.registered.includes(app.window), 'registered with the shell for the switcher to foreground');
  // A frame painted at once (the shell foregrounds and repaints the window
  // straight away) lands on the surface configured ahead of it.
  void app.options.submitFrame([{ image: new images.GrayImage(640, 480, 90), x: 0, y: 0 }], 0, 1);
  await f.render();
  const surface = f.controller.display.surfaces.get('window:notifications');
  assert.ok(surface, 'surface configured');
  assert.equal(surface.pixels[0], 90);
  assert.equal(surface.visible, false, 'stays hidden until the shell foregrounds it');
  // Already open: the same window, nothing new created or registered.
  const registeredBefore = f.registered.length;
  const again = f.shellOptions.openNotificationsWindow();
  assert.deepEqual([again.opened, again.window, f.inProcessApps.length, f.registered.length], [false, app, 1, registeredBefore]);
  // Closed (the selection moved on): frames stop, and the next open makes a new window.
  app.options.removeSurface(); app.options.onClosed();
  void app.options.submitFrame([{ image: new images.GrayImage(640, 480, 90), x: 0, y: 0 }], 0, 2);
  await f.render();
  assert.equal(f.controller.display.surfaces.has('window:notifications'), false);
  assert.equal(f.shellOptions.openNotificationsWindow().opened, true);
  assert.equal(f.inProcessApps.length, 2);
});

test('a paired keyboard: the bridge follows the G2 link, and its keys\' gestures go in with physical input', async () => {
  const f = fixture();
  await f.connect();
  // Connected is not enough: the firmware has to be one with the bridge.
  f.bridge.emitState('connected');
  assert.ok(!f.keyboard.calls.includes('ready'));
  f.bridge.listeners.firmware({ leftVersion: '2.3.0.24', rightVersion: '2.3.0.24', extension: 'Faceclaw/39' });
  assert.ok(!f.keyboard.calls.includes('ready'));
  f.bridge.listeners.firmware({ leftVersion: '2.3.0.24', rightVersion: '2.3.0.24', extension: 'Faceclaw/40' });
  assert.equal(f.keyboard.calls.at(-1), 'ready');
  assert.equal(f.keyboard.host.ready(), true);
  // The link dropping on its own ends it without a word to the firmware; coming back restores it.
  f.bridge.emitState('retrying', 'Reconnecting');
  assert.equal(f.keyboard.calls.at(-1), 'lost'); assert.equal(f.keyboard.host.ready(), false);
  f.bridge.emitState('connected');
  assert.equal(f.keyboard.calls.at(-1), 'ready');

  // A key's gesture is ordinary input from there on, tagged with the device it stands in for.
  f.received.length = 0;
  await f.keyboard.host.gesture('swipe-left', 'watch'); await f.keyboard.host.gesture('click', 'ring');
  await f.keyboard.host.gesture('long-press', 'watch');
  assert.deepEqual(f.received.map(input => `${input.type}/${input.source}`),
    ['swipe-left/watch', 'click/ring', 'long-press/watch', 'long-press-release/watch']);
  // A dark display: the bridge stops looking for an absent keyboard, a key wakes it, and it looks again.
  f.shell.sleep();
  assert.equal(f.keyboard.host.shouldReconnect(), false);
  f.keyboard.calls.length = 0; f.received.length = 0;
  f.keyboard.host.wake(); await f.render();
  assert.deepEqual(f.received.map(input => input.type), ['display-wake']);
  assert.equal(f.shell.isScreenOn(), true); assert.ok(f.keyboard.calls.includes('retry'));
  assert.equal(f.keyboard.host.shouldReconnect(), true);

  // Disconnecting on purpose lets the keyboard go while the link is still up.
  f.keyboard.calls.length = 0;
  await f.controller.disconnect();
  assert.equal(f.keyboard.calls[0], 'lost+release');
  assert.equal(f.keyboard.host.ready(), false);
});

test('a keyboard needs a G2: other glasses never bring the bridge up', async () => {
  glassesType = 'g1';
  try {
    const f = fixture();
    await f.connect();
    f.bridge.emitState('connected');
    f.bridge.listeners.firmware({ leftVersion: 'g1v0 0.5.66', rightVersion: 'g1v0 0.5.66', extension: 'Faceclaw/40' });
    assert.ok(!f.keyboard.calls.includes('ready'), f.keyboard.calls.join());
  } finally { glassesType = 'g2'; }
});

/** One raw ring event, as the session reports it; nothing runs until the clock moves. */
const RING_TICKS_APART = 200; // Far enough that the input filter doesn't take one for a repeat of the last.
let ringTick = 0;
const ringEvent = type => ({ kind: 'sys-event', containerName: '', eventType: type, eventSource: 2,
  systemExitReasonCode: 0, frameId: 0, ringInput: { type: 1, tick: ringTick += RING_TICKS_APART, aux: 0, speed: 0 } });
const CLICK = 0, SCROLL_UP = 1, SCROLL_DOWN = 2, RELEASE = 10;

test('inputs that arrive together are all applied in order, then share one paint', async () => {
  const f = fixture(); await f.connect();
  const log = [];
  const receive = f.shell.receiveInput;
  const paint = { settle: () => log.push('settle'), paint: async () => { log.push('paint'); } };
  f.shell.receiveInput = async input => {
    log.push(input.type); f.shellOptions.deferInputPaint(paint);
    return receive(input);
  };
  f.bridge.emitRing(ringEvent(SCROLL_DOWN)); f.bridge.emitRing(ringEvent(SCROLL_UP)); f.bridge.emitRing(ringEvent(CLICK));
  await f.advance(0); await f.advance(0);
  assert.deepEqual(log, ['scroll-down', 'settle', 'scroll-up', 'settle', 'click', 'paint']);
  // Settled once per input, however many inputs that paint nothing follow.
  log.length = 0;
  f.shell.receiveInput = async input => {
    log.push(input.type); if (input.type === 'scroll-down') f.shellOptions.deferInputPaint(paint);
    return receive(input);
  };
  f.bridge.emitRing(ringEvent(SCROLL_DOWN)); f.bridge.emitRing(ringEvent(SCROLL_UP)); f.bridge.emitRing(ringEvent(SCROLL_UP));
  await f.advance(0); await f.advance(0);
  assert.deepEqual(log, ['scroll-down', 'settle', 'scroll-up', 'scroll-up', 'paint']);
  assert.deepEqual(f.errors, []);
});

test('a paint that fails is reported and does not hold up the others or later inputs', async () => {
  const f = fixture(); await f.connect();
  const painted = [];
  f.shellOptions.deferInputPaint({ settle() {}, paint: async () => { throw new Error('bad paint'); } });
  f.shellOptions.deferInputPaint({ settle() {}, paint: async () => { painted.push('other'); } });
  await f.advance(0);
  assert.deepEqual(painted, ['other']);
  assert.match(f.errors.join(), /bad paint/);
  f.received.length = 0;
  f.bridge.emitRing(ringEvent(CLICK)); await f.advance(0); await f.advance(0);
  assert.equal(f.received.length, 1);
});

test('the shell repaints once for a burst, and not at all for scrolls and touch reports that leave it alone', async () => {
  const f = fixture(); await f.connect();
  const scenes = async (types, changesShell) => {
    f.shell.inputChangesShell = changesShell; f.shell.scenes = 0;
    for (const type of types) f.bridge.emitRing(ringEvent(type));
    await f.advance(0); await f.advance(0); await f.render();
    return f.shell.scenes;
  };
  await scenes([SCROLL_DOWN], false); // The first input since connecting also refreshes the clock.
  assert.equal(await scenes([SCROLL_DOWN, RELEASE, SCROLL_DOWN], false), 0);
  assert.equal(await scenes([SCROLL_DOWN], true), 1);
  assert.equal(await scenes([SCROLL_DOWN, SCROLL_DOWN, SCROLL_DOWN], true), 1);
  assert.equal(await scenes([CLICK, RELEASE], false), 1, 'a click may have changed what the shell shows');
  assert.ok(f.shell.settles >= 2, 'overlays still advance for the inputs that were not shown');
});

test('an input\'s shell paint does not wait for the ACK of the frame before it; other renders still do', async () => {
  const f = fixture(); await f.connect();
  f.shell.inputChangesShell = true;
  await f.hardware(SCROLL_DOWN); // The first input since connecting also refreshes the clock.
  const waiting = [];
  f.bridge.waitForFrameFinished = () => new Promise(resolve => waiting.push(resolve));
  const requestRender = () => f.controller.requestShellRender();
  const settle = async () => { await f.advance(0); await f.advance(0); };
  f.shell.scenes = 0;
  requestRender(); await settle();
  assert.equal(f.shell.scenes, 1); assert.equal(waiting.length, 1);
  requestRender(); await settle();
  assert.equal(f.shell.scenes, 1, 'a render nobody asked for by hand waits its turn');
  for (const expected of [2, 3]) {
    f.bridge.emitRing(ringEvent(SCROLL_DOWN)); await settle();
    assert.equal(f.shell.scenes, expected, 'each swipe is on its way at once');
  }
  waiting.shift()('sent'); await settle();
  assert.equal(f.shell.scenes, 3, 'the swipes\' paints already showed what the queued render was for');
  requestRender(); await settle();
  assert.equal(f.shell.scenes, 4, 'renders go on after the wait');
  assert.deepEqual(f.errors, []);
});

test('the Bluetooth log is appended to, and written whole only when it must be', async () => {
  const f = fixture();
  const LOG_FLUSH_MS = 500, LOG_LINES = 1000;
  const write = async (from, to) => { for (let i = from; i < to; i++) f.controller.logBluetooth(`line ${i}`); await f.advance(LOG_FLUSH_MS); };
  const lines = () => f.logFile.text.split('\n').filter(line => line.includes('line ')).map(line => Number(line.split('line ')[1]));
  const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);
  await write(0, 3);
  const writes = f.logFile.writes;
  await write(3, 5); await write(5, 6);
  assert.deepEqual(lines(), range(0, 6)); assert.equal(f.logFile.writes, writes); assert.ok(f.logFile.appends >= 2);
  // A failed append loses nothing: the next flush writes the file whole.
  f.logFile.failing = true; await write(6, 8); f.logFile.failing = false; await write(8, 9);
  assert.deepEqual(lines(), range(0, 9));
  // The file stays bounded, and always holds the newest lines.
  for (let i = 9; i < 3009; i += 250) await write(i, i + 250);
  assert.ok(lines().length <= 2 * LOG_LINES);
  assert.deepEqual(lines().slice(-LOG_LINES), range(2009, 3009));
  await write(3009, 5009);
  assert.deepEqual(lines(), range(4009, 5009));
});

test('the look-up angle goes to the glasses with each session and when it changes, not with other settings', async () => {
  const f = fixture();
  assert.deepEqual(f.lookUp.applied, []);
  await f.connect();
  assert.deepEqual(f.lookUp.applied, [20]);
  f.settingsChanged();
  assert.deepEqual(f.lookUp.applied, [20]);
  f.settings.angle = 35;
  f.settingsChanged();
  assert.deepEqual(f.lookUp.applied, [20, 35]);
});

test('with an angle this low the glasses may never report the head back down, so the board closes by itself', async () => {
  for (const [angle, closes] of [[5, true], [30, false]]) {
    const f = fixture();
    f.settings.angle = angle;
    await f.connect();
    f.shell.sleep(); await f.render();
    await f.hardware(12);
    assert.equal(f.controller.glance.isVisible(), true, `${angle} degrees`);
    await f.advance(f.settings.duration + 1000);
    assert.equal(f.controller.glance.isVisible(), !closes, `${angle} degrees`);
  }
});

test('a new time zone repaints what is on screen', async () => {
  const f = fixture();
  await f.connect();
  const repainted = [];
  for (const window of f.shell.getWindows()) window.requestRender = () => repainted.push(window.windowId);
  f.lookUp.timeZoneChanged();
  await f.render();
  assert.ok(repainted.length > 0);
  assert.deepEqual(repainted, f.shell.getWindows().map((window) => window.windowId));
  assert.deepEqual(f.errors, []);
});

test('the board gets the input first while it shows: it can keep it, or open an app and leave', async () => {
  const f = fixture();
  await f.connect();
  f.shell.sleep(); await f.render();
  await f.phone('click', 'ring');
  assert.equal(f.controller.glance.isVisible(), true);
  f.boardInput.answer = 'handled';
  await f.phone('scroll-down', 'ring');
  assert.equal(f.controller.glance.isVisible(), true);
  assert.equal(f.shell.isScreenOn(), false, 'the shell never saw it');
  f.boardInput.answer = { launch: 'terminal' };
  const opened = [];
  f.controller.launchApp = async (appId) => { opened.push([appId, f.shell.isScreenOn()]); };
  await f.phone('click', 'ring');
  assert.deepEqual(opened, [['terminal', true]]);
  assert.equal(f.controller.glance.isVisible(), false);
});

test('while a route is followed a look or a tap on the dark display brings up the directions, not the board', async () => {
  const f = fixture(); await f.connect();
  const woken = []; let canWake = true;
  f.controller.appHosts.set('navigate', { wakeWindow: (...args) => { woken.push(args); return canWake; }, windowCount: () => 1 });
  const look = async () => { f.shell.sleep(); await f.render(); await f.hardware(12); };
  await look(); assert.equal(f.controller.glance.isVisible(), true, 'no route: the board as ever'); assert.equal(woken.length, 0);
  await f.hardware(15);
  f.trip.windowId = 'navigate:main';
  await look(); assert.deepEqual(woken, [['navigate:main', true]]); assert.equal(f.controller.glance.isVisible(), false);
  await f.phone('click', 'ring'); assert.equal(woken.length, 2);
  canWake = false; await look(); assert.equal(f.controller.glance.isVisible(), true, 'a window that is gone leaves the board');
});
