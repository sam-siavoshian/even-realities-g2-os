const test = require('node:test');
const assert = require('node:assert/strict');
const { bordered } = require('./helpers/viewport.cjs');
const { shellEnv } = require('./helpers/shell-env.cjs');
const { phoneNotifications } = require('./helpers/phone-notifications.cjs');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function evaluate(source, requireModule, globals = {}) {
  const context = { exports: {}, require: requireModule, ...globals };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context);
  return context.exports;
}
const source = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const load = (file, requireModule) => evaluate(source(file), requireModule);

function store(settings = new Map()) {
  return load('app/native/notification-sources.ts', () => ({
    getStringSetting: (key, fallback) => settings.get(key) ?? fallback,
    setStringSetting: (key, value) => settings.set(key, value),
  }));
}
const mail = { packageName: 'com.mail', appName: 'Mail' };

/** dashboard-settings.ts over the same in-memory store, with `prefs` as its notification-sources. */
function dashboardSettings(settings, prefs) {
  return evaluate(source('app/ui/dashboard-settings.ts'), (id) => {
    if (id.includes('settings-store')) return {
      onSettingsStoreChanged() {}, getStringSetting: (key, fallback) => settings.get(key) ?? fallback,
      setStringSetting: (key, value) => settings.set(key, value),
      getBooleanSetting: (key, fallback) => settings.get(key) ?? fallback, setBooleanSetting: (key, value) => settings.set(key, value),
    };
    if (id.includes('notification-sources')) return prefs;
    if (id.includes('brightness-curve')) return require('../.test-build/app/g2/brightness-curve.js');
    if (id.includes('animation-speed')) return require('../.test-build/app/ui/animation-speed.js');
    return { Layer: class {}, ASSISTANT_MODEL_CHOICES: [] };
  }, { global: { isIOS: false } });
}

test('"Display new notifications" defaults to 15s; Off stops every popup, the filter still mutes single apps', () => {
  const settings = new Map();
  const prefs = store(settings);
  const api = dashboardSettings(settings, prefs);
  assert.equal(api.newNotificationDisplaySetting.get(), '15s');
  // Array.from: the module's arrays come from its own VM realm.
  const values = Array.from(api.newNotificationDisplaySetting.values);
  assert.deepEqual(values.map((value) => api.newNotificationDisplaySetting.displayValue(value)),
    ['Off', 'Until dismissed', '5s', '15s', '1min']);
  assert.deepEqual(values.map(api.newNotificationDisplayTimeoutMs), [null, null, 5_000, 15_000, 60_000]);
  assert.equal(api.shouldPopUpNewNotification(mail.packageName), true);
  prefs.setNotificationSourceEnabled(mail, false);
  assert.equal(api.shouldPopUpNewNotification(mail.packageName), false);
  assert.equal(api.shouldPopUpNewNotification('com.other'), true);
  api.newNotificationDisplaySetting.set('off');
  assert.equal(api.shouldPopUpNewNotification('com.other'), false);
  api.newNotificationDisplaySetting.set('until-dismissed');
  assert.equal(api.shouldPopUpNewNotification('com.other'), true);
});

test('sources default on and retain per-package choices and names across restart and rediscovery', () => {
  const settings = new Map();
  let prefs = store(settings);
  assert.equal(prefs.shouldShowNotificationOnGlasses(mail.packageName), true);
  prefs.rememberNotificationSources([mail, mail, { packageName: 'com.other', appName: 'Mail' }]);
  assert.equal(prefs.readNotificationSources().length, 2);
  prefs.setNotificationSourceEnabled({ ...mail, text: 'private notification content' }, false);
  assert.ok(!Array.from(settings.values()).join('').includes('private notification content'));
  prefs = store(settings);
  prefs.rememberNotificationSources([{ ...mail, appName: 'Renamed Mail' }, { packageName: 'com.new', appName: '' }]);
  assert.equal(prefs.shouldShowNotificationOnGlasses(mail.packageName), false);
  assert.equal(prefs.shouldShowNotificationOnGlasses('com.other'), true);
  assert.equal(prefs.shouldShowNotificationOnGlasses('com.new'), true);
  assert.equal(prefs.readNotificationSources().find((s) => s.packageName === mail.packageName).appName, 'Renamed Mail');
  prefs.setNotificationSourceEnabled(mail, true);
  assert.equal(store(settings).shouldShowNotificationOnGlasses(mail.packageName), true);
});

test('invalid saved source data falls back to enabled', () => {
  for (const raw of ['invalid', '{}', '[null, {}, {"packageName": 1}]']) {
    assert.equal(store(new Map([['notifications.sources', raw]])).shouldShowNotificationOnGlasses('com.mail'), true);
  }
});

function ui(fontSize = 16) {
  const prefs = store();
  const phone = phoneNotifications();
  phone.add({ ...mail, key: 'key', title: 'Message', text: 'Hello', category: '' });
  const read = phone.native.readActiveNotifications;
  phone.native.readActiveNotifications = (limit) => { const active = read(limit); prefs.rememberNotificationSources(active); return active; };
  const native = { 'native/notification-icons': phone.native, 'native/notification-sources': prefs };
  const env = shellEnv({ native, font: `app/fonts/terminus/ter-u${fontSize}n.bdf` });
  const { GrayImage } = env.load('graphics/image');
  const { SingleNotificationLayer } = env.load('ui/notifications');
  const { NotificationFilterLayer } = env.load('ui/notification-filter');
  let closes = 0;
  const ctx = { stack: { getBaseSize: () => bordered(540, 224), isFocused: () => true, pop: () => closes++ }, actions: { requestRender() {} } };
  const popup = new SingleNotificationLayer('key', { origin: 'new-notification-modal', onClose: () => closes++ });
  const trayCloses = [];
  const tray = new SingleNotificationLayer('key', { origin: 'notification-tray', onClose: (_ctx, gone) => trayCloses.push(gone) });
  const filter = new NotificationFilterLayer();
  let paintedBelow = 0;
  /** Paints a layer; the image also says which texts were drawn where. */
  const paint = (layer) => {
    const texts = [], { drawText } = GrayImage.prototype;
    GrayImage.prototype.drawText = function (font, x, y, text, value) { texts.push({ x, y, text }); return drawText.call(this, font, x, y, text, value); };
    try {
      return Object.assign(layer.paint(ctx, () => { paintedBelow++; return new GrayImage(540, 224); }), { texts });
    } finally { GrayImage.prototype.drawText = drawText; }
  };
  const input = (layer, type) => layer.handleInput({ type }, ctx);
  return { prefs, popup, tray, filter, paint, input, phone, closes: () => closes, trayCloses, paintedBelow: () => paintedBelow };
}

test('a notification the switcher selected reports back and dismissal to it, and repeats its last frame once gone', async () => {
  const app = ui();
  const labels = (image) => image.texts.map(({ text }) => text);
  assert.ok(labels(app.paint(app.tray)).includes('Back'));
  assert.ok(!labels(app.paint(app.tray)).some((text) => text.includes("Don't show")));
  await app.input(app.tray, 'double-click');
  await app.input(app.tray, 'click');
  assert.deepEqual(app.trayCloses, [false, false]);
  await app.input(app.tray, 'scroll-down');
  const last = app.paint(app.tray);
  await app.input(app.tray, 'click');
  assert.deepEqual(app.phone.cleared, ['key']);
  assert.deepEqual(app.trayCloses, [false, false, true]);
  // The switcher swaps in a neighbour after the paint; until then the paint
  // holds what was showing rather than the list below.
  const again = app.paint(app.tray);
  assert.deepEqual(app.trayCloses, [false, false, true, true]);
  assert.equal(app.paintedBelow(), 0);
  // (Compared unbaked: the menu highlight's draws animate with the clock.)
  assert.deepEqual(Buffer.from(again.pixels), Buffer.from(last.pixels));
  assert.deepEqual(again.drawList, last.drawList);
});

test('filter toggles persist after notifications disappear and discovers new sources while open', async () => {
  const app = ui();
  app.paint(app.filter);
  await app.input(app.filter, 'click');
  assert.equal(app.prefs.shouldShowNotificationOnGlasses(mail.packageName), false);
  app.phone.remove('key');
  app.phone.add({ packageName: 'com.alpha', appName: 'Alpha' });
  const image = app.paint(app.filter);
  assert.ok(image.texts.some(({ text }) => text === 'Alpha'));
  assert.ok(image.texts.some(({ text }) => text === 'Mail'));
  // A source inserted before the selection must not move the toggle to another app.
  await app.input(app.filter, 'click');
  assert.equal(app.prefs.shouldShowNotificationOnGlasses(mail.packageName), true);
  assert.equal(app.prefs.shouldShowNotificationOnGlasses('com.alpha'), true);
});

test('the popup offers only Back and Clear, inside the window with small and large fonts, and Clear closes it', async () => {
  for (const size of [12, 20]) {
    const app = ui(size);
    const image = app.paint(app.popup);
    const labels = image.texts.map(({ text }) => text);
    assert.ok(labels.includes('Back') && labels.includes('Clear'));
    assert.ok(!labels.some((text) => text.includes("Don't show")));
    assert.ok(image.texts.every(({ y }) => y >= 0 && y < image.height));
    await app.input(app.popup, 'scroll-down');
    await app.input(app.popup, 'scroll-down');
    await app.input(app.popup, 'click');
    assert.deepEqual(app.phone.cleared, ['key']);
    assert.equal(app.closes(), 1);
    assert.equal(app.prefs.shouldShowNotificationOnGlasses(mail.packageName), true);
  }
});

test('controller filters before waking or opening a popup, and still refreshes the tray', () => {
  const file = ts.createSourceFile('controller.ts', source('app/g2/dashboard-controller.ts'), ts.ScriptTarget.Latest, true);
  const controller = file.statements.find((node) => ts.isClassDeclaration(node) && node.name.text === 'DashboardController');
  const members = ['handleAndroidNotificationPosted', 'handleAndroidNotificationRemoved', 'popUpAndroidNotification']
    .map((name) => controller.members.find((node) => node.name?.getText(file) === name).getText(file));
  const { NotificationPopupDelay, notificationPopupDelayMs } = require('../.test-build/app/ui/shell/notification-popup-delay.js');
  const settings = new Map();
  const prefs = store(settings);
  const { newNotificationDisplaySetting, shouldPopUpNewNotification } = dashboardSettings(settings, prefs);
  let active = [{ ...mail, key: 'key' }];
  let wakes = 0, popups = 0, renders = 0, showsNotifications = true;
  const removed = [];
  const { Harness } = evaluate(`export class Harness { ${members.join('\n')} }`, null, {
    ALL_NOTIFICATIONS: 0x7fffffff,
    isQuietNotification: (notification) => notification.category === 'missed_call',
    readActiveNotifications: () => active,
    shouldPopUpNewNotification,
    notificationPopupDelayMs,
    shell: {
      isScreenOn: () => false,
      showsNotifications: () => showsNotifications,
      wake: () => { wakes++; return true; },
      openNotificationModal: () => popups++,
      notificationRemoved: (key) => removed.push(key),
    },
  });
  // Popup delays run when the test says so.
  let timers = [];
  const elapse = () => { const due = timers; timers = []; for (const timer of due) if (!timer.cancelled) timer.run(); };
  const instance = new Harness();
  instance.notificationPopups = new NotificationPopupDelay((key) => instance.popUpAndroidNotification(key), (run) => {
    const timer = { run, cancelled: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  });
  instance.requestShellRender = () => renders++;
  instance.appendLog = () => {};

  prefs.setNotificationSourceEnabled(mail, false);
  instance.handleAndroidNotificationPosted('key');
  instance.handleAndroidNotificationPosted('gone');
  elapse();
  assert.equal(wakes, 0);
  assert.equal(popups, 0);
  assert.equal(renders, 2);

  // Nothing on screen shows notifications: nothing to repaint.
  showsNotifications = false;
  instance.handleAndroidNotificationPosted('key');
  elapse();
  assert.equal(renders, 2);
  showsNotifications = true;

  prefs.setNotificationSourceEnabled(mail, true);
  instance.handleAndroidNotificationPosted('key');
  assert.equal(popups, 0, 'the popup waits out its delay');
  elapse();
  assert.equal(wakes, 1);
  assert.equal(popups, 1);

  // Withdrawn by its source during the delay: no wake, no popup, and the shell hears of it.
  active = [{ ...mail, key: 'working', foregroundService: true }];
  instance.handleAndroidNotificationPosted('working');
  active = [];
  instance.handleAndroidNotificationRemoved('working');
  elapse();
  assert.equal(wakes, 1);
  assert.equal(popups, 1);
  assert.deepEqual(removed, ['working']);

  // A missed call only goes into the list.
  active = [{ ...mail, key: 'missed', category: 'missed_call' }];
  instance.handleAndroidNotificationPosted('missed');
  elapse();
  assert.equal(wakes, 1);
  assert.equal(popups, 1);

  // The filter is checked again once the delay is over.
  active = [{ ...mail, key: 'key' }];
  instance.handleAndroidNotificationPosted('key');
  prefs.setNotificationSourceEnabled(mail, false);
  elapse();
  assert.equal(popups, 1);

  // "Display new notifications: Off" holds back every app's popup, also once the delay is over.
  prefs.setNotificationSourceEnabled(mail, true);
  newNotificationDisplaySetting.set('off');
  instance.handleAndroidNotificationPosted('key');
  elapse();
  newNotificationDisplaySetting.set('15s');
  instance.handleAndroidNotificationPosted('key');
  newNotificationDisplaySetting.set('off');
  elapse();
  assert.equal(wakes, 1);
  assert.equal(popups, 1);
});
