/**
 * The real shell, launcher, window host, menus and grid, with only the native
 * modules stubbed, to be driven gesture by gesture.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '../..');
const APP = path.join(ROOT, 'app');
const compiled = new Map();

function compile(file) {
  if (!compiled.has(file)) {
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    });
    compiled.set(file, vm.runInThisContext(`(function (exports, require, global) {${outputText}\n})`, { filename: file }));
  }
  return compiled.get(file);
}

/** Stands in for a native module nothing here depends on: any property, call or construction gives another one. */
function inert() {
  return new Proxy(function () {}, {
    get: (_target, name) => name === Symbol.toPrimitive ? () => '' : name === 'then' ? undefined : inert(),
    apply: () => inert(),
    construct: () => inert(),
  });
}

/** Load app modules; `native` maps module paths under app/, or packages, to stand-ins. */
function appLoader(native, globals = {}) {
  const cache = new Map();
  const resolve = (from, name) => {
    const base = name.startsWith('~/') ? path.join(APP, name.slice(2)) : path.resolve(path.dirname(from), name);
    return [`${base}.ts`, path.join(base, 'index.ts')].find((candidate) => fs.existsSync(candidate)) ?? `${base}.ts`;
  };
  const load = (file) => {
    if (cache.has(file)) return cache.get(file);
    const id = path.relative(APP, file).replace(/\.ts$/, '');
    if (id in native) return native[id];
    if (id.startsWith('native/')) return inert();
    const exports = {};
    cache.set(file, exports);
    compile(file)(exports, (name) => name.startsWith('.') || name.startsWith('~') ? load(resolve(file, name)) : native[name] ?? inert(), globals);
    return exports;
  };
  return (id) => load(path.join(APP, `${id}.ts`));
}

function settingsStore(values) {
  const listeners = new Set();
  const read = (key, fallback) => values.has(key) ? values.get(key) : fallback;
  const write = (key, value) => { values.set(key, value); for (const listener of [...listeners]) listener(key); };
  return { getStringSetting: read, getBooleanSetting: read, setStringSetting: write, setBooleanSetting: write,
    onSettingsStoreChanged: (listener) => { listeners.add(listener); return () => listeners.delete(listener); } };
}

const TERMINUS_16 = 'app/fonts/terminus/ter-u16n.bdf';

const APPS = ['blocks', 'calendar', 'files', 'flappy', 'music', 'notifications', 'settings', 'terminal', 'timer', 'weather']
  .map((appId) => ({ appId, label: appId, icon: 'file' }));

function shellEnv(options = {}) {
  const { settings = {}, native = {}, globals = {}, bitmapFont = true, font: fontFile = TERMINUS_16 } = options;
  // Off by default here: tests send double taps faster than anyone could, which counts as a run of them.
  const values = new Map(Object.entries({ 'display.armTapsSleep': false, ...settings }));
  const timings = { span: (_f, _n, fn) => fn(), spanCurrent: (_n, fn) => fn(), spanAsync: (_f, _n, fn) => fn(),
    runWithFrame: (_f, fn) => fn(), startFrame: () => 0, annotateFrame() {}, finishFrame() {}, logFrame() {}, spanStart() {}, spanEnd() {} };
  const mocks = {
    'native/settings-store': settingsStore(values),
    'native/frame-timings': timings,
    'native/svg-rasterizer': { rasterizeSvg: () => null },
    'native/notification-icons': { ALL_NOTIFICATIONS: {}, readActiveNotifications: () => [], readActiveNotificationIcons: () => ({ icons: [], keys: [], stale: false }), onAndroidNotificationsChanged: () => () => {}, openNotificationList: () => () => {} },
    'native/notification-types': { NOTIFICATION_ICON_SIZE: 25 },
    'native/phone-battery': { readPhoneBatteryState: () => ({ battery: 80, charging: false }) },
    ...native,
  };
  if (bitmapFont) {
    const { BdfFont } = appLoader(mocks)('graphics/bdffont');
    const font = BdfFont.parse(fs.readFileSync(path.join(ROOT, fontFile), 'utf8'));
    mocks['graphics/ui-fonts'] = { getDefaultSmallFont: () => font, getDefaultMediumFont: () => font, getDefaultLargeFont: () => font, getUnscaledSmallFont: () => font,
      getUiFontSelection: () => ({ kind: 'bitmap', face: 'terminus' }),
      UiFontOverride: class { small() { return font; } medium() { return font; } large() { return font; } } };
  }
  const load = appLoader(mocks, globals);
  const { shell, rawInputEventToInputEvent } = load('ui/shell/shell');
  const { makeInputEvent } = load('ui/gestures');
  const host = load('ui/shell/in-process-window');
  const { createInProcessWindow, YieldAtRootLayer } = host;
  let launcherLayer;
  host.createInProcessWindow = (options) => {
    if (options.appId === 'launcher') launcherLayer = options.baseLayer;
    return createInProcessWindow(options);
  };
  const { createLauncherWindow } = load('apps/launcher/launcher-app');
  const { GrayImage } = load('graphics/image');
  const { noopLayerActions } = load('ui/layers');
  const actions = { ...noopLayerActions, requestRender() {}, requestShellRender() {} };

  const screen = { on: true, foregroundAtWake: null };
  const frames = new Map(), launched = [], input = [];
  shell.configure({
    actions, getScreenTimeoutMs: () => null, requestShellRender() {},
    onScreenStateChanged: (on) => { screen.on = on; if (on) screen.foregroundAtWake = shell.foregroundWindow()?.windowId; },
  });

  /** An app window that records the input its root gets. */
  function openApp(appId, options = {}) {
    if (shell.getWindows().some((window) => window.windowId === appId)) { shell.focusWindow(appId); return; }
    const root = options.baseLayer ?? { paint: (ctx) => new GrayImage(ctx.stack.getBaseSize().width, ctx.stack.getBaseSize().height),
      handleInput: (event) => { input.push(event.type); } };
    const app = createInProcessWindow({
      appId, windowId: appId, title: appId, iconLetter: 'X', icon: apps.find((app) => app.appId === appId)?.icon, closeable: true,
      menuItems: () => options.menu ? [{ label: `${appId} option`, onSelect: (ctx) => ctx.stack.pop() }] : [],
      actions, submitFrame: async (planes) => { frames.set(appId, planes); }, setSurfaceVisible() {},
      ...options, baseLayer: options.wrap === false ? root : new YieldAtRootLayer(root),
    });
    if (options.claimsLongPress) app.window.claimsLongPress = options.claimsLongPress;
    shell.registerWindow(app.window);
    shell.focusWindow(appId);
    return app;
  }

  const apps = options.apps ?? APPS;
  const launcher = createLauncherWindow({
    actions, apps: () => apps, launchApp: (appId) => { launched.push(appId); openApp(appId, options.windows?.[appId]); }, uninstallApp() {},
    submitFrame: async (planes) => { frames.set('launcher', planes); }, setSurfaceVisible() {},
  });
  shell.registerWindow(launcher);
  shell.wake('window');
  shell.focusWindow('launcher');

  const send = async (...types) => {
    for (const type of types) await shell.receiveInput(makeInputEvent({ type, source: 'right-arm' }));
  };
  /** Where the wearer is, in one word. */
  const where = () => {
    if (!shell.isScreenOn()) return 'off';
    const top = shell.stack.layers.at(-1);
    if (shell.hasOverlay()) return top.title === 'System' ? 'menu' : top.constructor.name;
    const id = shell.foregroundWindow().windowId;
    if (shell.getFocus() === 'sidebar') return `switcher:${id}`;
    return id === 'launcher' ? 'grid' : id;
  };
  const env = { shell, load, send, where, apps, launched, input, frames, screen, values, openApp, launcher, launcherLayer, makeInputEvent, rawInputEventToInputEvent,
    menuLabels: () => shell.stack.layers.at(-1).items.map((item) => item.label) };
  return env;
}

module.exports = { shellEnv, appLoader };
