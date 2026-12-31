const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, deps, globals = {}) {
  const exports = {};
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, { exports, console, setTimeout, clearTimeout, ...globals, require(name) {
    assert.ok(name in deps, `Unexpected import ${name} in ${file}`);
    return deps[name];
  } });
  return exports;
}
const callbacks = () => ({ onTextDelta() {}, onToolActivity() {}, onTurnDone() {}, onError() {} });
const config = (model = 'terra', effort = 'low') => ({ kind: 'direct', llm: {
  provider: model === 'sonnet' ? 'anthropic' : 'openai', selection: model, model, effort, apiKey: 'secret-key',
} });
function sessions() {
  const turns = [];
  let synchronousError = false;
  const { AssistantSession } = load('app/assistant/session.ts', {
    '../prompts': { ASSISTANT_SYSTEM_PROMPT_BASE: '', buildAssistantSystemPrompt: () => '', describeAssistantContext: () => '' },
    './bridge-client': { assistantBridge: {} },
    './direct-backend': { DirectAssistantBackend: class { runTurn(options) {
      const turn = { ...options, cancelled: false };
      turns.push(turn);
      if (synchronousError) options.callbacks.onError('failed');
      return { cancel() { turn.cancelled = true; } };
    } } },
    './tool-registry': { toolRegistry: { listTools: () => [] } },
  });
  function done(text) {
    const turn = turns.at(-1);
    turn.messages.push({ role: 'assistant', content: text });
    turn.callbacks.onTextDelta(text, text);
    turn.callbacks.onTurnDone({ stopReason: 'end_turn' });
  }
  return { AssistantSession, turns, done, setError() { synchronousError = true; } };
}
function conversations(saved = '') {
  const env = sessions();
  const { AssistantConversations } = load('app/assistant/conversations.ts', {
    './session': { AssistantSession: env.AssistantSession },
    './models': { supportedAssistantModel: value => value, ASSISTANT_MODEL_VALUES: ['auto', 'terra', 'sonnet'] },
  });
  let stored = '';
  const store = new AssistantConversations((model, effort) => config(model, effort), () => 'terra', (value) => { stored = value; }, saved);
  return { ...env, store, saved: () => stored };
}

test('voice conversations reuse selected history; sessions isolate context and persist without credentials', () => {
  const env = conversations();
  const firstId = env.store.current().id;
  const voice = env.store.ensureSession();
  voice.sendUtterance('Remember the blue door', {}, callbacks());
  assert.equal(env.store.create(), false);
  env.done('I will remember.');
  const chat = env.store.ensureSession();
  assert.equal(chat, voice);
  chat.sendUtterance('What color?', {}, callbacks());
  assert.equal(env.turns.at(-1).messages[0].content, 'Remember the blue door');
  assert.equal(chat.transcript[1].text, 'I will remember.');
  env.done('Blue.');
  assert.ok(env.store.create());
  env.store.ensureSession().sendUtterance('A separate topic', {}, callbacks());
  assert.equal(env.turns.at(-1).messages.length, 1);
  env.done('New topic.');
  assert.ok(env.store.select(firstId));
  assert.equal(env.store.ensureSession(), voice);
  const restored = conversations(env.saved());
  assert.equal(restored.store.current().id, firstId);
  assert.equal(restored.store.ensureSession().transcript.at(-1).text, 'Blue.');
  assert.equal(env.saved().includes('secret-key'), false);
  restored.store.ensureSession().sendUtterance('Continue after restart', {}, callbacks());
  assert.equal(restored.turns.at(-1).messages[0].content, 'Remember the blue door');
});

test('model and effort changes retain transcript and apply only to the chosen session', () => {
  const env = conversations();
  const original = env.store.current().id;
  env.store.ensureSession().sendUtterance('hello', {}, callbacks());
  assert.equal(env.store.configure('sonnet', 'high'), false);
  env.done('hi');
  env.store.configure('sonnet', 'high');
  env.store.ensureSession().sendUtterance('follow up', {}, callbacks());
  assert.equal(env.turns.at(-1).provider, 'anthropic');
  assert.equal(env.turns.at(-1).effort, 'high');
  assert.equal(env.turns.at(-1).messages[0].content, 'hello');
  env.done('still here');
  env.store.create();
  assert.equal(env.store.current().model, 'terra');
  assert.equal(env.store.current().reasoning, 'default');
  env.store.select(original);
  assert.equal(env.store.current().reasoning, 'high');
});

test('cancelled tools and late callbacks cannot mutate the next turn or its history', () => {
  const env = sessions();
  const session = new env.AssistantSession(config());
  session.sendUtterance('first', {}, callbacks());
  const old = env.turns[0];
  old.callbacks.onTextDelta('partial', 'partial');
  session.cancel();
  session.sendUtterance('second', {}, callbacks());
  old.messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: 'late' }] });
  old.callbacks.onTextDelta('late', 'late');
  old.callbacks.onTurnDone({ stopReason: 'end_turn' });
  assert.equal(session.isTurnActive(), true);
  assert.equal(session.transcript[1].text, 'partial');
  assert.equal(JSON.stringify(env.turns[1].messages).includes('tool_result'), false);
  env.done('new answer');
  assert.equal(session.isTurnActive(), false);
});

test('tool names are sanitized, shortened to 64 characters, kept distinct, and mapped back', () => {
  const env = sessions();
  const pkg = 'com.example.some-long-developer-name.evenhub';
  const names = ['glasses.get_state', `app.${pkg}.set_metronome_tempo_and_signature`,
    `app.${pkg}.set_metronome_tempo_and_signature_v2`, 'a.b', 'a_b'];
  const registry = { listTools: () => names.map(name => ({ name, description: '', inputSchema: { type: 'object' } })) };
  const session = new env.AssistantSession(config(), registry);
  session.sendUtterance('hi', {}, callbacks());
  const turn = env.turns.at(-1);
  const apiNames = turn.buildTools().map(tool => tool.name);
  assert.equal(apiNames[0], 'glasses_get_state');
  assert.ok(apiNames.every(name => /^[a-zA-Z0-9_-]{1,64}$/.test(name)), apiNames.join(', '));
  assert.equal(new Set(apiNames).size, names.length);
  assert.match(apiNames[1], /^app_com_example_/);
  assert.match(apiNames[1], /tempo_and_signature$/);
  assert.deepEqual(apiNames.slice(3), ['a_b', 'a_b_2']);
  assert.deepEqual(apiNames.map(turn.resolveToolName), names);
  // The same canonical name shortens the same way on the next turn.
  assert.deepEqual(turn.buildTools().map(tool => tool.name), apiNames);
});

test('synchronous provider errors do not leave a permanently active turn', () => {
  const env = sessions(); env.setError();
  const session = new env.AssistantSession(config());
  session.sendUtterance('hello', {}, callbacks());
  assert.equal(session.isTurnActive(), false);
  assert.equal(session.status, 'failed');
});

function shellEnv({ wakeAction = 'voice-input', skipConfirmation = false } = {}) {
  const gestures = load('app/ui/gestures.ts', {});
  class Image { constructor(width = 576, height = 260) { this.width = width; this.height = height; } }
  const images = { GrayImage: Image, G2_LENS_WIDTH: 640, G2_LENS_HEIGHT: 480 };
  const timings = { spanCurrent: (_, fn) => fn(), span: (_, __, fn) => fn(), spanAsync: (_, __, fn) => fn(),
    startFrame: () => 0, annotateFrame() {}, finishFrame() {}, runWithFrame: (_, fn) => fn() };
  const layers = load('app/ui/layers.ts', {
    './viewport': require('../.test-build/app/ui/viewport.js'),
    '../graphics/image': images, '../graphics/plane': { dimPlanes: (planes) => planes },
    '../native/frame-timings': timings, './gestures': gestures,
    '../graphics/screen-size': { screenWidth: () => 640, screenHeight: () => 480 },
  });
  class Menu {
    constructor(title, items) { this.title = title; this.items = items; this.selectedIndex = 0; }
    selectItem(index) { this.selectedIndex = index; return this; }
    paint(_ctx, below) { return below(); }
    handleInput(event, ctx) { if (event.type === 'double-click') ctx.stack.pop(); }
  }
  const voiceDialogs = [];
  const settings = { wakeWordActionSetting: { get: () => wakeAction }, brightnessSetting: { get: () => 'auto' },
    assistantSkipConfirmationSetting: { get: () => skipConfirmation } };
  const { shell, rawInputEventToInputEvent } = load('app/ui/shell/shell.ts', {
    '../../graphics/shell-scene': { encodeShellScene: () => new Uint8Array([0, 0]) },
    '../../graphics/image': images, '../../graphics/plane': {}, '../../graphics/ui-fonts': {}, '../../g2/events': load('app/g2/events.ts', {}),
    '../gestures': gestures, '../layers': layers, '../menu': { MenuLayer: Menu },
    '../../graphics/textwrap': {}, './silent-notice': {},
    './incoming-notices': { IncomingNotices: class { constructor() { return new Proxy(this, { get: () => () => false }); } } },
    '../input-monitor': load('app/ui/input-monitor.ts', {}),
    './voice-input': { VoiceInputLayer: class {
      constructor(options) { this.options = options; voiceDialogs.push(options); }
      startCapture() {}
      onRemoved() { this.options.onClosed(); }
    } }, './keyboard-input': {}, './voice-activity': { voiceActivity: { setActive() {} } }, './assistant': {},
    '../../assistant/conversations': {}, '../../assistant/models': {}, '../../native/settings-store': {},
    '../notifications': {}, '../notification-groups': {}, '../dashboard-settings': settings, './ambient-cards': {},
    './chrome-layer': { ShellChromeLayer: class {} }, './modal-layer': {}, './tool-debug-layer': {},
    './brightness-picker-layer': {}, './incoming-notices': { IncomingNotices: class { clear() {} over(planes) { return planes; } takeInput() { return false; } isShowing() { return false; } } }, '../notification-groups': {}, './notification-modal-queue': load('app/ui/shell/notification-modal-queue.ts', {}),
    './notification-popup-timeout': {},
    '../../native/notification-icons': {}, '../../native/notification-sources': {},
    '../../assistant/tool-registry': {}, '../../assistant/date-format': {}, './geometry': {
      sidebarWidth: () => 64, minWindowTop: () => 96, switcherPosition: () => 'left', uiDepth: () => 0,
      screenWidth: () => 640, screenHeight: () => 480,
      appViewportRect: () => ({ x: 64, y: 124, width: 576, height: 260 }),
    },
  });
  const { createInProcessWindow } = load('app/ui/shell/in-process-window.ts', {
    '../../graphics/image': images, '../../native/frame-timings': timings,
    '../../util/render-freshness': { beginRenderPass() {}, endRenderPass: () => false },
    '../gestures': gestures, '../layers': layers, '../window-menu': { WindowMenuLayer: Menu },
    './chrome-layer': { windowIcon: () => () => null }, './geometry': { appViewport: () => ({ width: 576, height: 260 }), setAppImmersive: () => false },
    './shell': { shell },
  });
  const input = [], menus = [];
  let microphone = false;
  const app = createInProcessWindow({
    appId: 'talk', windowId: 'talk', title: 'Talk', iconLetter: 'T', closeable: true, holdToTalk: true,
    baseLayer: { paint: () => new Image(), handleInput(event) {
      input.push(event.type);
      if (event.type === 'long-press') microphone = true;
      if (event.type === 'long-press-release') microphone = false;
      if (event.type === 'double-click') shell.yieldFocusToSidebar();
    } },
    menuItems: () => [{ label: 'New session', onSelect() {} }],
    onAppMenuOpened() { menus.push('app'); microphone = false; },
    onSystemMenuOpened() { menus.push('system'); microphone = false; },
    isVoiceCapturing: () => microphone,
    actions: layers.noopLayerActions, submitFrame: async () => {}, setSurfaceVisible() {},
  });
  shell.registerWindow(app.window);
  shell.focusWindow('talk');
  return { shell, app, input, menus, voiceDialogs, rawInputEventToInputEvent, microphone: () => microphone, event: (type) => gestures.makeInputEvent({ type }) };
}

test('wakeword wakes the shared shell, respects its action, and opens only one hands-free assistant dialog', async () => {
  for (const wakeAction of ['off', 'turn-screen-on', 'voice-input']) {
    const env = shellEnv({ wakeAction, skipConfirmation: true });
    env.shell.isAssistantAvailable = () => true;
    env.shell.sleep();
    const event = env.rawInputEventToInputEvent({ kind: 'even-ai', eventType: 1, eventSource: 0 });
    assert.equal(event.type, 'wakeword');
    await env.shell.receiveInput(event);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(env.shell.isScreenOn(), wakeAction !== 'off');
    assert.equal(env.voiceDialogs.length, wakeAction === 'voice-input' ? 1 : 0);
    if (wakeAction === 'voice-input') {
      const options = env.voiceDialogs[0];
      assert.equal(options.handsFree, true);
      assert.equal(options.autoSend, true);
      assert.equal(options.sendTargets[options.defaultTargetIndex].id, 'assistant');
      await env.shell.receiveInput(event);
      assert.equal(env.voiceDialogs.length, 1);
    }
    env.shell.stack.clearToBase();
  }
});

test('a hold-to-talk window\'s holds bypass the escape timer; release, menus and double tap follow the requested routing', async () => {
  const env = shellEnv();
  await env.shell.receiveInput(env.event('long-press'));
  assert.equal(env.microphone(), true);
  assert.equal(env.shell.escapeMenuTimer, null);
  await env.shell.receiveInput(env.event('long-press-release'));
  assert.equal(env.microphone(), false);
  assert.deepEqual(env.input, ['long-press', 'long-press-release']);
  await env.shell.receiveInput(env.event('click'));
  assert.deepEqual(env.menus, ['app']);
  assert.equal(env.app.stack.isAtBase(), false);
  await env.shell.receiveInput(env.event('short-then-long-press'));
  assert.deepEqual(env.menus, ['app', 'system']);
  assert.equal(env.app.stack.isAtBase(), true);
  assert.equal(env.shell.stack.isAtBase(), false);
  await env.shell.receiveInput(env.event('long-press-release'));
  assert.deepEqual(env.input, ['long-press', 'long-press-release']);
  env.shell.stack.clearToBase();
  env.shell.focusWindow('talk');
  await env.shell.receiveInput(env.event('double-click'));
  assert.equal(env.shell.isWindowFocused('talk'), false);
});

test('ordinary apps retain long-press system menu and games retain the escape timer', async () => {
  const env = shellEnv();
  env.app.window.holdToTalk = false;
  await env.shell.receiveInput(env.event('long-press'));
  assert.deepEqual(env.menus, ['system']);
  assert.deepEqual(env.input, []);
  env.shell.stack.clearToBase();
  env.app.window.claimsLongPress = () => true;
  await env.shell.receiveInput(env.event('long-press'));
  assert.notEqual(env.shell.escapeMenuTimer, null);
  await env.shell.receiveInput(env.event('long-press-release'));
  assert.equal(env.shell.escapeMenuTimer, null);
});
