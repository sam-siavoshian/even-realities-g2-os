// Screens that used to go quiet on the wearer: text cut with no way to read
// it, a tap or a failure with no answer, a place in a list forgotten.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { shellEnv } = require('./helpers/shell-env.cjs');
const { bordered } = require('./helpers/viewport.cjs');

const VIEWPORT = bordered(576, 287);

/** One function of a module that can't be loaded here (a worker, a phone page), with `scope` standing in for the rest of it. */
function functionFrom(file, name, scope) {
  const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), ts.ScriptTarget.Latest, true);
  let found;
  const visit = (node) => { if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node; else ts.forEachChild(node, visit); };
  visit(source);
  assert.ok(found, `${name} in ${file}`);
  const code = ts.transpile(found.getText(source), { target: ts.ScriptTarget.ES2020 });
  return new Function(...Object.keys(scope), `${code}; return ${name};`)(...Object.values(scope));
}

/** One layer on a stack of its own, and what it last drew as text. */
function hosted(env, layer) {
  const { LayerStack, noopLayerActions } = env.load('ui/layers');
  const { GrayImage } = env.load('graphics/image');
  const texts = [], drawText = GrayImage.prototype.drawText;
  const stack = new LayerStack(layer, noopLayerActions, VIEWPORT, () => true);
  return {
    stack,
    send: (type) => stack.handleInput(env.makeInputEvent({ type, source: 'right-arm' })),
    text: () => {
      texts.length = 0;
      GrayImage.prototype.drawText = function (font, x, y, text, value) { texts.push({ text, right: x + font.measureText(text) }); return drawText.call(this, font, x, y, text, value); };
      try { stack.paint(); } finally { GrayImage.prototype.drawText = drawText; }
      return texts.map((entry) => entry.text);
    },
    texts,
  };
}

function notificationsEnv(count, extra = {}) {
  let active = Array.from({ length: count }, (_, i) => ({ key: `k${i}`, packageName: 'mail', appName: 'Mail', title: `Title ${i}`,
    text: 'short', bigText: '', lines: [], actions: [], postTime: 0, subText: '', infoText: '', summaryText: '', ...extra }));
  const env = shellEnv({ native: {
    'native/notification-icons': { ALL_NOTIFICATIONS: 99, readActiveNotifications: () => active, readNotificationIconByKey: () => ({ icon: null, stale: false }),
      readActiveNotificationIcons: () => ({ icons: [], keys: [], stale: false }), onAndroidNotificationsChanged: () => () => {},
      clearNotifications: (keys) => { active = active.filter((n) => !keys.includes(n.key)); return true; } },
  } });
  const { NotificationsListLayer } = env.load('ui/notifications');
  return hosted(env, new NotificationsListLayer());
}

test('dismissing a notification leaves the list where it was', async () => {
  const app = notificationsEnv(8);
  app.text();
  for (let i = 0; i < 4; i++) await app.send('scroll-down');
  await app.send('click');
  app.text();
  assert.ok(!app.text().includes('1/2'), 'all of it is on the page already');
  // Back, Clear.
  await app.send('scroll-down');
  await app.send('click');
  app.text();
  await app.send('click');
  assert.ok(app.text().includes('Title 5'), 'the next one down is selected, not the first');
});

test('a long notification can be read to its end', async () => {
  const words = Array.from({ length: 300 }, (_, i) => `word${i}`);
  const app = notificationsEnv(1, { bigText: words.join(' ') });
  app.text();
  await app.send('click');
  assert.ok(!app.text().join(' ').includes('word299'), 'the page itself cannot hold it');
  let seen = '';
  for (let page = 0; page < 20; page++) { seen += ` ${app.text().join(' ')}`; await app.send('scroll-down'); }
  assert.ok(seen.includes('word299'));
  for (let page = 0; page < 21; page++) await app.send('scroll-up');
  assert.ok(app.text().includes('Back') && app.text().join(' ').includes('word0 '), 'and up is its start again');
});

test('a tap on a calendar event shows all of it', async () => {
  const location = Array.from({ length: 40 }, (_, i) => `street${i}`).join(' ');
  const event = { id: 'e', title: 'Dentist', location, startMs: Date.now() + 3600_000, endMs: Date.now() + 7200_000, allDay: false };
  const env = shellEnv({ native: {
    'native/calendar': { readUpcomingEvents: () => [event], getCalendarReadState: () => 'ready' },
    'native/calendar-permissions': { hasCalendarPermission: () => true },
  } });
  const { CalendarLayer } = env.load('apps/calendar/calendar');
  const app = hosted(env, new CalendarLayer(() => {}));
  assert.ok(!app.text().join(' ').includes('street39'));
  await app.send('click');
  assert.ok(app.text().join(' ').includes('street39'));
  await app.send('double-click');
  assert.ok(app.text().includes('Calendar'));
});

test('a failed weather refresh keeps the forecast on screen and says so', async () => {
  const env = shellEnv();
  const { WeatherLayer } = env.load('apps/weather/weather');
  const layer = Object.create(WeatherLayer.prototype), full = new WeatherLayer();
  Object.assign(layer, full);
  const current = { temperatureF: 61, condition: null, isDaytime: true, description: 'Partly cloudy', humidityPercent: 40, windSpeedMph: 3, windDirection: 'N', observed: true, timestampMs: Date.now() };
  const forecast = [{ name: 'Tonight', temperatureF: 50, precipitationPercent: 10, shortForecast: 'Clear' }];
  let state = { phase: 'error', status: 'No network.', current, forecast, source: null, locationName: 'Oakland' };
  layer.state = () => state;
  const app = hosted(env, layer);
  const shown = app.text();
  assert.ok(shown.includes('Partly cloudy') && shown.includes('Tonight'), shown.join('|'));
  assert.ok(shown.some((text) => text.includes('update failed')));
  state = { ...state, current: null, forecast: [] };
  assert.ok(app.text().includes('No network.'), 'with nothing to show, the error has the page');
});

test('menu titles and rows end inside the menu', () => {
  const env = shellEnv();
  const { WindowMenuLayer } = env.load('ui/window-menu');
  const long = 'A session name that goes on well past the edge of the menu it is in';
  const app = hosted(env, new WindowMenuLayer(long, [{ label: long, onSelect() {} }]));
  app.text();
  const right = (VIEWPORT.width + 272) / 2;
  const cut = app.texts.filter((entry) => entry.text.startsWith('A session'));
  assert.ok(cut.length >= 1);
  for (const entry of cut) { assert.match(entry.text, /\.\.\.$/); assert.ok(entry.right <= right, `${entry.right} > ${right}`); }
});

test('Settings on iPhone: the screen timeout is offered, the rotation that does nothing is not, and Disconnect keeps the help text', async () => {
  const env = shellEnv({ globals: { isIOS: true } });
  const { createSettingsAppWindow } = env.load('apps/settings/settings-app');
  const { noopLayerActions } = env.load('ui/layers');
  const menus = env.load('ui/dashboard/settings-menus');
  const labels = (section) => menus.createSettingsPanelLayer().sections.find((entry) => entry.label === section).items.map((item) => item.label);
  assert.ok(labels('Display').includes('Screen timeout'));
  // Everything the on-glasses onboarding asks can be changed here.
  for (const label of ['Display mode', 'Font and size', 'App switcher position', 'Depth']) assert.ok(labels('Display').includes(label), label);
  const sections = menus.createSettingsPanelLayer().sections.map((entry) => entry.label);
  for (const gone of ['Privacy', 'Developer']) assert.ok(!sections.includes(gone), sections.join());
  assert.ok(!labels('Phone display').includes('Rotation'), labels('Phone display').join());
  let disconnects = 0;
  const app = createSettingsAppWindow({ actions: { ...noopLayerActions, disconnect: () => { disconnects++; } }, submitFrame: async () => {},
    setSurfaceVisible() {}, removeSurface() {}, onClosed() {} });
  const layers = app.inProcess.stack.layers.length;
  app.focusSection('Quit');
  env.shell.registerWindow(app.window); env.shell.focusWindow('settings');
  await env.send('click', 'click');
  assert.equal(disconnects, 1);
  assert.equal(app.inProcess.stack.layers.length, layers);
});

test('Transcribe and Translate hold the screen on while they listen, Teleprompter while a script is open', () => {
  const env = shellEnv({ globals: { isIOS: true } });
  const { voiceActivity } = env.load('ui/shell/voice-activity');
  const { noopLayerActions } = env.load('ui/layers');
  const options = { actions: noopLayerActions, submitFrame: async () => {}, setSurfaceVisible() {}, removeSurface() {}, onClosed() {},
    startContinuousVoiceCapture() {}, stopContinuousVoiceCapture() {}, appendLog() {} };
  for (const [module, create] of [['apps/transcribe/transcribe-app', 'createTranscribeAppWindow'], ['apps/translate/translate-app', 'createTranslateAppWindow']]) {
    const { window } = env.load(module)[create](options);
    assert.equal(window.keepsScreenOn(), false, module);
    voiceActivity.setActive(true, 'continuous-capture');
    assert.equal(window.keepsScreenOn(), true, module);
    voiceActivity.setActive(false, 'continuous-capture');
    window.close();
  }
  const reader = env.load('apps/teleprompter/reader').TeleprompterReaderLayer;
  const { window, stack } = env.load('apps/teleprompter/teleprompter-app').createTeleprompterAppWindow(options);
  assert.equal(window.keepsScreenOn(), false);
  stack.push(Object.create(reader.prototype));
  assert.equal(window.keepsScreenOn(), true);
});

test('a tap stops and starts Transcribe, and it says why it is not listening', async (t) => {
  let onStatus, onTranscript, shared = false;
  const calls = [];
  const bridge = { recording: false, recordingFailed: false, onMicLevel: () => () => {}, onSpeechPause: () => () => {}, onRecordingChange: () => () => {},
    onStatus: (fn) => { onStatus = fn; fn({ status: 'Ready to send', listening: false, detail: '' }); return () => {}; },
    onTranscript: (fn) => { onTranscript = fn; return () => {}; } };
  const env = shellEnv({ native: { 'native/voice-control': { voiceControlBridge: bridge } } });
  const status = (text, state = {}) => onStatus({ status: text, listening: false, detail: '', ...state });
  const { TranscribeLayer } = env.load('apps/transcribe/transcribe');
  const layer = new TranscribeLayer('stamp', null, '', {
    start: () => { calls.push('start'); status('Starting microphone...', { notListening: 'starting' }); },
    stop: () => { calls.push('stop'); if (!shared) status('Recognizing…', { notListening: 'finishing' }); },
  });
  const app = hosted(env, layer), shows = () => app.text().join(' ');
  t.after(() => layer.onRemoved()); // The level meter's timer.
  layer.start(() => {}, () => false);
  layer.startListening();
  assert.match(shows(), /Starting microphone/); assert.doesNotMatch(shows(), /● st/);
  status('Listening...', { listening: true });
  assert.match(shows(), /● stop/);
  onTranscript({ text: 'one two', isFinal: false });
  await app.send('click');
  assert.match(shows(), /Stopped · ● start/);
  onTranscript({ text: 'One two three.', isFinal: true }); status('Ready to send');
  assert.match(shows(), /One two three\./, 'the last words still arrive'); assert.doesNotMatch(shows(), /Ready to send/);
  await app.send('click'); status('Listening...', { listening: true });
  onTranscript({ text: 'four', isFinal: false });
  status('No microphone audio received.', { notListening: 'failed' });
  assert.match(shows(), /● start.*three\. four.*No microphone audio received\./, 'nothing heard is lost, and the reason is readable');
  await app.send('click'); status('Listening...', { listening: true });
  shared = true; await app.send('click');
  onTranscript({ text: 'for another window', isFinal: false });
  assert.doesNotMatch(shows(), /another window/);
  assert.deepEqual(calls, ['start', 'stop', 'start', 'start', 'stop']);
});

test('opening Transcribe again listens again, in the window that is still there', async (t) => {
  const env = shellEnv();
  const app = env.load('apps/transcribe/index').default;
  const calls = [];
  let open = null;
  t.after(() => open?.window.close());
  const { noopLayerActions } = env.load('ui/layers');
  const actions = { ...noopLayerActions, startContinuousVoiceCapture: () => { calls.push('start'); }, stopContinuousVoiceCapture: () => { calls.push('stop'); } };
  const ctx = { launchInProcessApp: async (_id, _surface, create) => {
    open ??= create({ actions, submitFrame: async () => {}, setSurfaceVisible() {}, removeSurface() {}, onClosed: () => { open = null; } });
  } };
  await app.launch(ctx); assert.deepEqual(calls, ['start']);
  await app.launch(ctx); assert.deepEqual(calls, ['start', 'start']);
  open.window.close(); assert.deepEqual(calls, ['start', 'start', 'stop']);
  await app.launch(ctx); assert.deepEqual(calls.slice(3), ['start'], 'a closed window is not talked to');
});

test('holding again while "Nothing heard." shows starts over at once', async () => {
  const env = shellEnv();
  const window = env.openApp('terminal').window;
  window.longPressVoice = () => 'send'; window.receiveTextInput = () => {};
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await env.send('long-press'); await settle();
  const first = env.shell.stack.layers.at(-1);
  first.startedAtMs -= 5000; // Held long enough to have said something.
  await env.send('long-press-release'); await settle();
  first.performAutoSend();
  assert.equal(first.showsNotice, true);
  await env.send('long-press'); await settle();
  const second = env.shell.stack.layers.at(-1);
  assert.notEqual(second, first); assert.equal(second.isCapturing, true);
  assert.equal(env.shell.stack.layers.length, 2, 'the notice is gone');
  second.dismiss();
});

test('coming back from a pairing or firmware page reconnects, unless the wearer had disconnected', async () => {
  for (const disconnected of [false, true]) {
    let suppressed = disconnected;
    const seen = [];
    const go = functionFrom('app/phone-ui/main-page.ios.ts', 'navigateDevicePage', {
      isAutoReconnectSuppressed: () => suppressed, suppressAutoReconnect: () => { suppressed = true; }, resumeAutoReconnect: () => { suppressed = false; },
      holdAutoConnect: (hold) => { seen.push(['hold', hold]); },
      controller: { disconnect: async () => { seen.push(['disconnect', suppressed]); } },
      Frame: { topmost: () => ({ navigate: ({ moduleName }) => seen.push([moduleName]) }) },
    });
    await go('phone-ui/config-page');
    assert.deepEqual(seen, [['disconnect', true], ['hold', true], ['phone-ui/config-page']], 'let go of first, with no redial in between or while the page is open');
    assert.equal(suppressed, disconnected);
  }
});

test('a T3 Code approval opens on its command: a stray tap answers nothing, and the whole command can be read', async () => {
  const env = shellEnv();
  const { wrapText } = env.load('graphics/textwrap');
  const { getDefaultSmallFont } = env.load('graphics/ui-fonts');
  const { MENU_ROW_INSET, MENU_ROW_TEXT_INSET } = env.load('ui/menu');
  const { WINDOW_MENU_LAYOUT, WindowMenuLayer } = env.load('ui/window-menu');
  const { LIST_ROW_TEXT_INSET } = env.load('ui/metrics');
  const command = `git push origin feature --force-with-lease ${'&& echo done '.repeat(20)}&& echo end`;
  const rows = functionFrom('app/apps/t3code/t3code-app.worker.ts', 'menuTextRows', {
    ...env.load('graphics/textwrap'), wrapText, font: getDefaultSmallFont, WINDOW_MENU_LAYOUT, MENU_ROW_INSET, MENU_ROW_TEXT_INSET, LIST_ROW_TEXT_INSET,
    MENU_TEXT_MAX_ROWS: 4, TEXT_ROW_VALUE: 140, SELECTED_TEXT_ROW_VALUE: 255,
  })(command);
  assert.ok(rows.length > 4);
  assert.equal(rows.map((row) => row.label).join('').replace(/ /g, ''), command.replace(/ /g, ''));
  let approved = 0;
  const app = hosted(env, new WindowMenuLayer('Approve command?', [...rows, { label: 'Approve', onSelect: () => { approved++; } }]));
  app.text();
  await app.send('click'); assert.equal(approved, 0);
  for (const _row of rows) await app.send('scroll-down');
  await app.send('click'); assert.equal(approved, 1);
});

test('picking a file the teleprompter cannot read says which ones it can', async () => {
  const env = shellEnv({ globals: { isIOS: true }, native: {
    'native/file-access': { listDirectory: () => [{ name: 'photo.png', path: '/photo.png', isDirectory: false }], readTextFile: () => '' },
  } });
  const { noopLayerActions } = env.load('ui/layers');
  const { shell } = env.load('ui/shell/shell');
  const alerts = [];
  shell.showAlert = (text) => alerts.push(text);
  const browser = env.load('apps/files/file-browser');
  let options;
  browser.FileBrowserLayer = class { constructor(given) { options = given; } };
  const { stack } = env.load('apps/teleprompter/teleprompter-app').createTeleprompterAppWindow({ actions: noopLayerActions,
    submitFrame: async () => {}, setSurfaceVisible() {}, removeSurface() {}, onClosed() {} });
  stack.paint();
  for (let i = 0; i < 3 && !options; i++) { await stack.handleInput(env.makeInputEvent({ type: 'click', source: 'right-arm' })); }
  assert.ok(options, 'the picker opened');
  options.onFilePicked({ name: 'photo.png', path: '/photo.png' }, { stack });
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /\.txt/);
});

test('a store app that is opening says so, rather than that it is installing', async () => {
  const app = { id: 1, packageId: 'a', name: 'Alpha', version: '1', creatorName: '', tagline: 'Notes', description: '', categories: [],
    installCount: 0, likeCount: 0, firstPublishedAt: '', iconPath: '', changelog: '', fileSize: 0 };
  const env = shellEnv({ native: {
    'apps/evenhub/even-api': { evenHubApi: { getStoreAppDetail: async () => null } },
    'apps/evenhub/installed-apps': { getInstalledEvenHubApp: () => ({ packageId: 'a', version: '1', iconFile: 'x' }), installedEvenHubAppId: (id) => id },
    'apps/evenhub/updates': { describeUpdate: () => ({}) },
  } });
  const { EvenHubStoreDetailLayer } = env.load('apps/evenhub/store-detail-layer');
  let opened;
  const page = hosted(env, new EvenHubStoreDetailLayer(app, { appendLog() {}, launchApp: () => new Promise((resolve) => { opened = resolve; }) }));
  assert.ok(page.text().includes('Launch'));
  await page.send('click');
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(page.text().includes('Launching...'), page.text().join('|'));
  opened();
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(page.text().includes('Launch'));
});

/** The assistant overlay after a reply, with what it last drew. */
function assistantReply(env, reply) {
  const { AssistantLayer } = env.load('ui/shell/assistant');
  const { GrayImage } = env.load('graphics/image');
  const calls = [];
  const layer = new AssistantLayer({ requestRender() {} }, { onFollowUp: () => calls.push('follow-up'), onCancel: () => calls.push('cancel'), onClose: () => calls.push('close') });
  layer.startTurn();
  layer.onTextDelta('', reply);
  const send = (type) => layer.handleInput(env.makeInputEvent({ type, source: 'right-arm' }), {});
  const text = () => {
    const texts = [], image = new GrayImage(640, 480), drawText = image.drawText;
    image.drawText = function (font, x, y, line, value) { texts.push(line); return drawText.call(this, font, x, y, line, value); };
    layer.paint({}, () => image);
    return texts.join(' ');
  };
  return { layer, calls, send, text };
}

test('swipes scroll a long assistant reply to its start and back, then reach the menu below it', () => {
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const { layer, calls, send, text } = assistantReply(shellEnv(), words);
  layer.onTurnDone();
  assert.ok(text().includes('word199') && !text().includes('word0 '), 'opens on the end, as before');
  assert.match(text(), /scroll/);
  for (let i = 0; i < 40; i++) send('scroll-up');
  assert.ok(text().includes('word0 ') && !text().includes('word199'));
  let downs = 0;
  while (!text().includes('word199')) { send('scroll-down'); assert.ok(++downs < 40); }
  send('scroll-down');
  send('click');
  assert.deepEqual(calls, ['follow-up'], 'the next swipe after the end moves to Follow-up');
});

test('a long assistant reply scrolls while it is still coming in, and tap and double tap keep their meaning', () => {
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join(' ');
  const { layer, calls, send, text } = assistantReply(shellEnv(), words);
  assert.match(text(), /scroll/, 'said on the very first paint');
  for (let i = 0; i < 40; i++) send('scroll-up');
  layer.onTextDelta('', `${words} more`);
  assert.ok(text().includes('word0 '), 'new text does not pull the wearer back down');
  send('click');
  assert.deepEqual(calls, []);
  layer.onTurnDone();
  text();
  send('click');
  assert.deepEqual(calls, ['close'], 'tap is still Done');
  layer.startTurn();
  send('double-click');
  assert.deepEqual(calls, ['close', 'cancel']);
});

test('swipes on a short assistant reply still pick between Done and Follow-up', () => {
  for (const swipe of ['scroll-down', 'scroll-up']) {
    const { layer, calls, send, text } = assistantReply(shellEnv(), 'Sure.');
    layer.onTurnDone();
    assert.doesNotMatch(text(), /scroll/);
    send(swipe);
    send('click');
    assert.deepEqual(calls, ['follow-up'], swipe);
  }
});

/** A notification with one quick action opened from the list; `settle` reports what became of the action. */
async function quickAction() {
  let active = [{ key: 'k', packageName: 'mail', appName: 'Mail', title: 'Hi', text: 'short', bigText: '', lines: [],
    actions: [{ index: 0, title: 'Archive', enabled: true }], postTime: 0, subText: '', infoText: '', summaryText: '' }];
  const settles = [], alerts = [];
  const env = shellEnv({ native: { 'native/notification-icons': { ALL_NOTIFICATIONS: 99, readActiveNotifications: () => active,
    readNotificationIconByKey: () => ({ icon: null, stale: false }), readActiveNotificationIcons: () => ({ icons: [], keys: [], stale: false }),
    onAndroidNotificationsChanged: () => () => {}, clearNotifications: () => true,
    invokeNotificationAction: (_key, _index, settled) => { settles.push(settled); return true; } } } });
  env.shell.showAlert = (text, title) => alerts.push([title, text]);
  const { NotificationsListLayer } = env.load('ui/notifications');
  const app = hosted(env, new NotificationsListLayer());
  app.text(); await app.send('click'); app.text();
  await app.send('scroll-down'); await app.send('click');
  return { ...app, settles, alerts, remove: () => { active = []; }, settle: (sent) => settles[0]?.(sent),
    later: () => new Promise((resolve) => setTimeout(resolve, 5)) };
}

test('a notification quick action says it is being sent, and then whether it was', async () => {
  for (const [sent, word] of [[true, 'sent'], [false, 'failed']]) {
    const page = await quickAction();
    assert.ok(page.text().includes('Archive: sending...'), page.text().join('|'));
    await page.send('click');
    assert.equal(page.settles.length, 1, 'a second tap while it is going does not send it twice');
    page.settle(sent);
    assert.ok(page.text().includes(`Archive: ${word}`));
    await page.send('scroll-up');
    assert.ok(!page.text().includes(`Archive: ${word}`) && page.text().some((line) => line.startsWith('Mail')), 'the next input puts the app back');
    await page.later();
    assert.deepEqual(page.alerts, []);
  }
});

test('a quick action whose notification goes away is still answered', async () => {
  const taken = await quickAction();
  taken.settle(true); taken.remove(); taken.text();
  await taken.later();
  assert.deepEqual(taken.alerts, [['Archive', 'Sent.']]);
  const left = await quickAction();
  await left.send('double-click');
  left.settle(false);
  await left.later();
  assert.deepEqual(left.alerts, [['Archive', 'Could not be sent.']]);
});

test("the Glanceboard's health card on iPhone follows Apple Health, and never stores or shows sample data", () => {
  const files = [];
  let phase = 'ask', changed, watching = 0;
  const source = { phase: () => phase, snapshot: () => null, locked: () => false, requestAccess() { files.push('asked'); },
    watch(listener) { changed = listener; watching++; return () => { watching--; }; } };
  const env = shellEnv({ globals: { isIOS: true }, native: {
    'health/health-seed': { isFixtureData: () => true, seedFixturesIfNeeded: () => { files.push('seeded'); } },
    'health/health-live': { syncLiveRecords() {}, requestFreshPull() {} },
    'health/health-store-files': { healthStore: () => { files.push('read'); return { samplesInRange: () => [], sleepSessions: () => [] }; } },
    'native/health': { healthSource: () => source },
  } });
  const { GrayImage } = env.load('graphics/image');
  const texts = [], drawText = GrayImage.prototype.drawText;
  GrayImage.prototype.drawText = function (font, x, y, text, value) { texts.push(text); return drawText.call(this, font, x, y, text, value); };
  try {
    const widget = new (env.load('apps/glanceboard/widgets/health-widget').HealthWidget)();
    let renders = 0;
    widget.start(() => { renders++; });
    widget.paint(new GrayImage(288, 144));
    assert.ok(texts.includes('Not set up yet'), texts.join('|'));
    texts.length = 0;
    phase = 'ready';
    changed();
    widget.paint(new GrayImage(288, 144));
    assert.equal(renders, 2);
    assert.ok(!texts.includes('Not set up yet'), texts.join('|'));
    widget.stop();
    assert.equal(watching, 0);
  } finally { GrayImage.prototype.drawText = drawText; }
  assert.deepEqual(files, []);
});

/** Hold, scroll to a row of the system menu, tap it. */
async function chooseInSystemMenu(env, label) {
  await env.send('long-press');
  assert.ok(env.menuLabels().includes(label), `${label} in ${env.menuLabels()}`);
  const menu = env.shell.stack.layers.at(-1);
  while (menu.selectedItem.label !== label) await env.send('scroll-down');
  await env.send('click');
}

test('backing out of the system menu, or a dialog it opened, goes back to where it was opened', async () => {
  const env = shellEnv({ settings: { 'display.brightness': '40' } });
  env.openApp('weather');
  const choose = (label) => chooseInSystemMenu(env, label);
  await env.send('long-press', 'long-press-release');
  assert.equal(env.where(), 'menu');
  await env.send('double-click');
  assert.equal(env.where(), 'weather', 'not the app switcher, where a second double-tap turns the display off');
  await choose('Brightness');
  assert.equal(env.where(), 'BrightnessPickerLayer');
  await env.send('double-click');
  assert.equal(env.where(), 'weather');
  await choose('Debug');
  await env.send('double-click');
  assert.equal(env.where(), 'weather');

  await choose('Switch app');
  assert.equal(env.where(), 'switcher:weather');
  await env.send('long-press', 'double-click');
  assert.equal(env.where(), 'switcher:weather', 'opened from the switcher, it goes back there');

  await env.send('click', 'long-press', 'scroll-up', 'click');
  assert.equal(env.where(), 'switcher:launcher', 'closing the app still leaves the switcher selected');
});

test('the system menu opens the app menu for someone who does not know tap-then-hold', async () => {
  const env = shellEnv();
  const app = env.openApp('weather', { menu: true });
  for (const from of ['window', 'sidebar']) {
    if (from === 'sidebar') env.shell.yieldFocusToSidebar();
    await chooseInSystemMenu(env, 'App menu');
    assert.equal(env.where(), 'weather', from);
    assert.deepEqual(app.stack.top.items.map((item) => item.label), ['weather option'], from);
    await env.send('double-click');
    assert.ok(app.stack.isAtBase(), from);
  }
  env.openApp('timer');
  await env.send('long-press');
  assert.ok(!env.menuLabels().includes('App menu'), 'an app without a menu has no row for one');
});

test('a tap in a terminal session starts talking to it, and only while it is attached', () => {
  const posted = [], finished = [];
  let phase = 'attached', open = false;
  const window = { kind: 'view', windowId: 'terminal:1', client: { state: () => ({ phase }) }, emulator: { afterWrites: (run) => run() }, menu: { isOpen: () => open, handleInput: async () => {} } };
  const worker = 'app/apps/terminal/terminal-app.worker.ts';
  const stubs = {
    activeViewId: null, post: (message) => posted.push({ ...message }), renderAndSubmit() {}, directionalFallback: (event) => event,
    CHOOSING_KEYS: { click: 'Enter' }, answerChoice: () => false, windows: new Map([[window.windowId, window]]),
    frameTimings: { finishFrame: (frame) => finished.push(frame) },
  };
  const handleInput = functionFrom(worker, 'handleInput', { ...stubs, handleViewGesture: functionFrom(worker, 'handleViewGesture', stubs) });
  handleInput(window, { type: 'click' }, 7);
  assert.deepEqual(posted, [{ type: 'start-voice-input', windowId: 'terminal:1' }]);
  assert.deepEqual(finished, [7], 'the session itself is not drawn again');
  phase = 'failed';
  handleInput(window, { type: 'click' }, 8);
  phase = 'attached'; open = true;
  handleInput(window, { type: 'click' }, 9);
  assert.equal(posted.length, 1, 'nothing to send to, or an open menu that owns the tap');
  assert.deepEqual(finished, [7, 8]);
});

test('the look-up screen is on until switched off, for the app and for its workers alike', () => {
  const env = shellEnv({ bitmapFont: false });
  const { glanceboardEnabledSetting, glanceSlotSettings } = env.load('apps/glanceboard/glanceboard-settings');
  const { isWeatherCardInUse, isT3CodeWidgetInUse, isTerminalWidgetConfigured } = env.load('apps/glanceboard/configuration');
  assert.equal(glanceboardEnabledSetting.get(), true);
  assert.equal(isWeatherCardInUse(), true, 'the default first slot counts');
  assert.equal(isT3CodeWidgetInUse(), false);
  assert.equal(isTerminalWidgetConfigured(), false);
  glanceSlotSettings()[0].set('none');
  assert.equal(isWeatherCardInUse(), false);
  glanceSlotSettings()[0].set('clock');
  glanceboardEnabledSetting.set(false);
  assert.equal(isWeatherCardInUse(), false);
});
